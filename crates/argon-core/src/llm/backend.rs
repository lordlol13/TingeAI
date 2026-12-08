//! Нативный рантайм локальной LLM Qwen3-1.7B на базе `llama-cpp-2` (§2.6, F6.1–F6.10).
//!
//! Оптимизации под мобильные ограничения (RAM ~1.5–2 GB, латентность <1s):
//! - `use_mmap = true`, `use_mlock = false` — веса Q4_K_M отображаются с диска по страницам без копирования в кучу.
//! - Квантованный K-кэш `Q8_0` и V-кэш `F16` (`n_ctx = 1024` по умолчанию) для минимального расхода ОЗУ.
//! - Предварительная однократная оценка статичного system-промпта Qwen3 (`[0..prefix_len]`) при загрузке модели;
//!   между запросами очищается только суффикс `prefix_len..` (`clear_kv_cache_seq`).
//! - Явный non-thinking prefill Qwen3 (`<think>\n\n</think>\n` + `/no_think`) + GBNF-грамматика JSON.

use crate::error::CoreError;
use crate::llm::PROMPT_QWEN3_TOOL_VERSION;
use crate::types::{LlmInfo, LlmParams, LlmRuntimeStats};

#[derive(Debug, Clone)]
pub struct NativeInferOutput {
    pub raw_text: String,
    pub prompt_ms: u32,
    pub gen_ms: u32,
    pub total_ms: u32,
    pub prompt_tokens: u32,
    pub generated_tokens: u32,
    pub decode_tok_per_sec: f64,
    pub kv_partial_clear_ok: bool,
    pub rss_bytes: u64,
}

/// Трекер телеметрии KV-кэша (включая fallback для гибридных/DeltaNet-моделей при `clear_kv_cache_seq`).
#[derive(Debug, Clone)]
pub struct KvCacheTelemetryTracker {
    pub kv_fallback_count: u64,
    pub kv_total_turns: u64,
    pub last_partial_clear_ok: bool,
    pub last_prompt_tokens: u32,
    pub last_generated_tokens: u32,
    pub last_decode_tok_per_sec: f64,
}

impl Default for KvCacheTelemetryTracker {
    fn default() -> Self {
        Self {
            kv_fallback_count: 0,
            kv_total_turns: 0,
            last_partial_clear_ok: true,
            last_prompt_tokens: 0,
            last_generated_tokens: 0,
            last_decode_tok_per_sec: 0.0,
        }
    }
}

impl KvCacheTelemetryTracker {
    pub fn compute_decode_tok_per_sec(generated_tokens: u32, gen_ms: u32) -> f64 {
        if generated_tokens == 0 {
            return 0.0;
        }
        if gen_ms == 0 {
            return (generated_tokens as f64) * 1000.0;
        }
        (generated_tokens as f64) * 1000.0 / (gen_ms as f64)
    }

    pub fn record_turn(
        &mut self,
        partial_clear_ok: bool,
        prompt_tokens: u32,
        generated_tokens: u32,
        gen_ms: u32,
    ) {
        self.kv_total_turns = self.kv_total_turns.saturating_add(1);
        if !partial_clear_ok {
            self.kv_fallback_count = self.kv_fallback_count.saturating_add(1);
        }
        self.last_partial_clear_ok = partial_clear_ok;
        self.last_prompt_tokens = prompt_tokens;
        self.last_generated_tokens = generated_tokens;
        self.last_decode_tok_per_sec =
            Self::compute_decode_tok_per_sec(generated_tokens, gen_ms);
    }

    pub fn kv_fallback_rate(&self) -> f64 {
        if self.kv_total_turns == 0 {
            0.0
        } else {
            self.kv_fallback_count as f64 / self.kv_total_turns as f64
        }
    }

    pub fn apply_to_stats(&self, stats: &mut LlmRuntimeStats) {
        stats.last_prompt_tokens = self.last_prompt_tokens;
        stats.last_generated_tokens = self.last_generated_tokens;
        stats.last_decode_tok_per_sec = self.last_decode_tok_per_sec;
        stats.last_kv_partial_clear_ok = self.last_partial_clear_ok;
        stats.kv_fallback_count = self.kv_fallback_count;
        stats.kv_total_turns = self.kv_total_turns;
        stats.kv_fallback_rate = self.kv_fallback_rate();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn format_structured_log(
        &self,
        mode: &str,
        model_id: &str,
        prompt_ms: u32,
        gen_ms: u32,
        total_ms: u32,
        rss_bytes: u64,
    ) -> String {
        format!(
            "[llm_telemetry] mode={} model={} prompt_ms={} gen_ms={} total_ms={} prompt_tokens={} completion_tokens={} decode_tok_s={:.2} kv_partial_clear_ok={} kv_fallback_count={} kv_total_turns={} kv_fallback_rate={:.4} rss_bytes={}",
            mode,
            model_id,
            prompt_ms,
            gen_ms,
            total_ms,
            self.last_prompt_tokens,
            self.last_generated_tokens,
            self.last_decode_tok_per_sec,
            self.last_partial_clear_ok,
            self.kv_fallback_count,
            self.kv_total_turns,
            self.kv_fallback_rate(),
            rss_bytes,
        )
    }
}

/// Удаляет случайные теги `<think>...</think>` или одиночные `<think>` / `</think>` в non-thinking режиме.
pub fn strip_stray_think_tags(raw: &str) -> String {
    let mut s = raw.to_string();
    while let Some(start) = s.find("<think>") {
        if let Some(rel_end) = s[start + 7..].find("</think>") {
            let end = start + 7 + rel_end + 8;
            s.replace_range(start..end, "");
        } else {
            s.replace_range(start..start + 7, "");
        }
    }
    s.replace("</think>", "").trim().to_string()
}

/// Текущий резидентный объём памяти процесса (RSS в байтах) для телеметрии и профилирования.
pub fn current_rss_bytes() -> u64 {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
            let mut hwm_kb = 0u64;
            for line in status.lines() {
                if let Some(rest) = line.strip_prefix("VmRSS:") {
                    if let Some(kb_str) = rest.split_whitespace().next() {
                        if let Ok(kb) = kb_str.parse::<u64>() {
                            return kb.saturating_mul(1024);
                        }
                    }
                } else if let Some(rest) = line.strip_prefix("VmHWM:") {
                    if let Some(kb_str) = rest.split_whitespace().next() {
                        if let Ok(kb) = kb_str.parse::<u64>() {
                            hwm_kb = kb;
                        }
                    }
                }
            }
            return hwm_kb.saturating_mul(1024);
        }
        0
    }
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        #[allow(non_snake_case)]
        struct ProcessMemoryCounters {
            cb: u32,
            PageFaultCount: u32,
            PeakWorkingSetSize: usize,
            WorkingSetSize: usize,
            QuotaPeakPagedPoolUsage: usize,
            QuotaPagedPoolUsage: usize,
            QuotaPeakNonPagedPoolUsage: usize,
            QuotaNonPagedPoolUsage: usize,
            PagefileUsage: usize,
            PeakPagefileUsage: usize,
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcess() -> *mut core::ffi::c_void;
            fn K32GetProcessMemoryInfo(
                process: *mut core::ffi::c_void,
                ppsmem_counters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }

        let mut counters = ProcessMemoryCounters {
            cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
            PageFaultCount: 0,
            PeakWorkingSetSize: 0,
            WorkingSetSize: 0,
            QuotaPeakPagedPoolUsage: 0,
            QuotaPagedPoolUsage: 0,
            QuotaPeakNonPagedPoolUsage: 0,
            QuotaNonPagedPoolUsage: 0,
            PagefileUsage: 0,
            PeakPagefileUsage: 0,
        };
        // SAFETY: `counters` корректно инициализирован и передаётся валидный `cb`.
        let ok = unsafe {
            let proc = GetCurrentProcess();
            K32GetProcessMemoryInfo(proc, &mut counters, counters.cb)
        };
        if ok != 0 {
            counters.WorkingSetSize as u64
        } else {
            0
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "windows")))]
    {
        0
    }
}

/// Разделяет бюджет потоков на decode (ограничен 1..=4 производительными ядрами, упирается в пропускную способность памяти)
/// и prefill/batch (до 6 потоков, упирается в вычисления).
pub fn compute_thread_split(requested_threads: u32, hw_threads: u32) -> (u32, u32) {
    if requested_threads == 1 {
        return (1, 1);
    }
    let base = if requested_threads == 0 {
        4
    } else {
        requested_threads.clamp(1, 16)
    };
    let n_threads_decode = base.clamp(1, 4);
    let n_threads_batch = base
        .max(hw_threads.clamp(1, 6))
        .clamp(n_threads_decode, 6);
    (n_threads_decode, n_threads_batch)
}

/// Выбирает число потоков decode и prefill/batch с учётом явного `n_threads_batch` (> 0) из `LlmParams`.
pub fn resolve_thread_split(params: &LlmParams, hw_threads: u32) -> (u32, u32) {
    let (n_threads_decode, computed_batch) = compute_thread_split(params.n_threads, hw_threads);
    let n_threads_batch = if params.n_threads_batch > 0 {
        params.n_threads_batch.clamp(1, 16)
    } else {
        computed_batch
    };
    (n_threads_decode, n_threads_batch)
}

#[cfg(feature = "llm")]
mod native_impl {
    use super::*;
    use crate::llm::{gbnf_ru_tool_call_suffix_grammar, system_prompt_qwen3_ru};
    use llama_cpp_2::context::params::{KvCacheType, LlamaContextParams};
    use llama_cpp_2::context::LlamaContext;
    use llama_cpp_2::llama_backend::LlamaBackend;
    use llama_cpp_2::llama_batch::LlamaBatch;
    use llama_cpp_2::model::params::LlamaModelParams;
    use llama_cpp_2::model::LlamaModel;
    use llama_cpp_2::sampling::LlamaSampler;
    use llama_cpp_2::token::LlamaToken;
    use std::mem::ManuallyDrop;
    use std::num::NonZeroU32;
    use std::path::Path;
    use std::sync::OnceLock;
    use std::time::Instant;

    const DEFAULT_N_CTX: u32 = 1024;
    const DEFAULT_MAX_TOKENS: u32 = 64;
    const CHUNK_BATCH_SIZE: usize = 512;
    const TOOL_JSON_PREFILL: &str = "{\"tool\":\"";

    static GLOBAL_LLAMA_BACKEND: OnceLock<Result<LlamaBackend, String>> = OnceLock::new();

    fn get_global_backend() -> Result<&'static LlamaBackend, CoreError> {
        let res = GLOBAL_LLAMA_BACKEND.get_or_init(|| {
            let mut backend = LlamaBackend::init().map_err(|e| format!("{e}"))?;
            backend.void_logs();
            Ok(backend)
        });
        res.as_ref().map_err(|reason| CoreError::ConfigError {
            reason: format!("Не удалось инициализировать llama.cpp бэкенд: {reason}"),
        })
    }

    struct LoadedModelAndCtx {
        // ВАЖНО: `ctx` обязан быть удалён ДО `_model` (гарантируется в `Drop`).
        ctx: ManuallyDrop<LlamaContext<'static>>,
        _model: Box<LlamaModel>,
    }

    impl Drop for LoadedModelAndCtx {
        fn drop(&mut self) {
            // SAFETY: `_model` ещё жив на куче и будет удалён строго после завершения `ManuallyDrop::drop`.
            unsafe {
                ManuallyDrop::drop(&mut self.ctx);
            }
        }
    }

    impl LoadedModelAndCtx {
        fn model(&self) -> &LlamaModel {
            self._model.as_ref()
        }
    }

    pub struct LlamaCppRuntime {
        inner: LoadedModelAndCtx,
        model_id: String,
        model_size_bytes: u64,
        n_ctx: u32,
        max_tokens_default: u32,
        temperature_default: f32,
        prefix_tokens: Vec<LlamaToken>,
        prefix_cached: bool,
        telemetry: KvCacheTelemetryTracker,
        last_stats: LlmRuntimeStats,
        tool_grammar_sampler: LlamaSampler,
        tool_chain_sampler: LlamaSampler,
        batch: LlamaBatch<'static>,
    }

    impl LlamaCppRuntime {
        pub fn load(
            model_path: &str,
            model_id: String,
            params: &LlmParams,
        ) -> Result<Self, CoreError> {
            let path = Path::new(model_path);
            let meta = std::fs::metadata(path).map_err(|e| CoreError::ConfigError {
                reason: format!("Файл GGUF-модели недоступен ({model_path}): {e}"),
            })?;
            let model_size_bytes = meta.len();

            let backend = get_global_backend()?;

            let n_ctx = if params.n_ctx == 0 {
                DEFAULT_N_CTX
            } else {
                params.n_ctx.clamp(512, 4096)
            };
            let hw_threads = std::thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(4);
            let (n_threads_decode, n_threads_batch) = resolve_thread_split(params, hw_threads);
            let max_tokens_default = if params.max_tokens == 0 {
                DEFAULT_MAX_TOKENS
            } else {
                params.max_tokens.clamp(16, 512)
            };

            let model_params = LlamaModelParams::default()
                .with_n_gpu_layers(0)
                .with_use_mmap(true)
                .with_use_mlock(false);

            let model = Box::new(
                LlamaModel::load_from_file(backend, path, &model_params).map_err(|e| {
                    CoreError::ConfigError {
                        reason: format!("Ошибка загрузки GGUF ({model_path}): {e}"),
                    }
                })?,
            );

            let ctx_params = LlamaContextParams::default()
                .with_n_ctx(NonZeroU32::new(n_ctx))
                .with_n_batch(CHUNK_BATCH_SIZE as u32)
                .with_n_ubatch(CHUNK_BATCH_SIZE as u32)
                .with_n_threads(n_threads_decode as i32)
                .with_n_threads_batch(n_threads_batch as i32)
                .with_type_k(KvCacheType::Q8_0)
                .with_type_v(KvCacheType::F16)
                // Flash Attention отключён: при F16 V-кэше на CPU скалярные/SIMD-ядра быстрее (~ -280 мс/вызов).
                .with_flash_attention_policy(0)
                .with_no_perf(true);

            // SAFETY: `_model` размещён в `Box` с фиксированным адресом в куче, а `LoadedModelAndCtx::drop`
            // гарантирует удаление `ctx` строго до удаления `_model`.
            let static_model_ref: &'static LlamaModel =
                unsafe { &*(model.as_ref() as *const LlamaModel) };

            let ctx = static_model_ref.new_context(backend, ctx_params).map_err(|e| {
                CoreError::ConfigError {
                    reason: format!("Ошибка создания KV-контекста llama.cpp: {e}"),
                }
            })?;

            let mut inner = LoadedModelAndCtx {
                ctx: ManuallyDrop::new(ctx),
                _model: model,
            };

            let prefix_text = format!(
                "<|im_start|>system\n{}\n/no_think<|im_end|>\n",
                system_prompt_qwen3_ru().trim()
            );
            let prefix_tokens = inner
                .model()
                .vocab()
                .tokenize(prefix_text.as_bytes(), false, true);

            if prefix_tokens.len() + 64 >= n_ctx as usize {
                return Err(CoreError::ConfigError {
                    reason: format!(
                        "Слишком маленький n_ctx ({n_ctx}) для system-префикса ({} токенов)",
                        prefix_tokens.len()
                    ),
                });
            }

            let mut batch = LlamaBatch::new(CHUNK_BATCH_SIZE, 1);
            decode_tokens_chunked(&mut inner.ctx, &mut batch, &prefix_tokens, 0, false)?;

            let rss_now = current_rss_bytes();
            let telemetry = KvCacheTelemetryTracker::default();
            let mut stats = LlmRuntimeStats {
                model_id: model_id.clone(),
                model_size_bytes,
                n_ctx,
                kv_cache_type: "K:Q8_0/V:F16".to_string(),
                prefix_tokens_cached: prefix_tokens.len() as u32,
                last_prompt_ms: 0,
                last_gen_ms: 0,
                last_total_ms: 0,
                last_rss_bytes: rss_now,
                last_prompt_tokens: 0,
                last_generated_tokens: 0,
                last_decode_tok_per_sec: 0.0,
                last_kv_partial_clear_ok: true,
                kv_fallback_count: 0,
                kv_total_turns: 0,
                kv_fallback_rate: 0.0,
            };
            telemetry.apply_to_stats(&mut stats);

            let tool_grammar_sampler = LlamaSampler::grammar(
                static_model_ref,
                gbnf_ru_tool_call_suffix_grammar(),
                "root",
            )
            .map_err(|e| CoreError::ConfigError {
                reason: format!("Ошибка компиляции GBNF-грамматики суффикса: {e}"),
            })?;

            let tool_chain_sampler = LlamaSampler::chain(
                [
                    tool_grammar_sampler.clone(),
                    LlamaSampler::greedy(),
                ],
                true,
            );

            Ok(Self {
                inner,
                model_id,
                model_size_bytes,
                n_ctx,
                max_tokens_default,
                temperature_default: params.temperature,
                prefix_tokens,
                prefix_cached: true,
                telemetry,
                last_stats: stats,
                tool_grammar_sampler,
                tool_chain_sampler,
                batch,
            })
        }

        pub fn info(&self) -> LlmInfo {
            LlmInfo {
                model_id: self.model_id.clone(),
                prompt_version: PROMPT_QWEN3_TOOL_VERSION.to_string(),
                n_ctx: self.n_ctx,
            }
        }

        pub fn stats(&self) -> LlmRuntimeStats {
            self.last_stats.clone()
        }

        pub fn model_id(&self) -> &str {
            &self.model_id
        }

        fn ensure_prefix_cached(&mut self) -> Result<bool, CoreError> {
            let prefix_len = self.prefix_tokens.len() as u32;
            if self.prefix_cached {
                let partial_ok = self
                    .inner
                    .ctx
                    .clear_kv_cache_seq(Some(0), Some(prefix_len), None)
                    .unwrap_or(false);
                if partial_ok {
                    return Ok(true);
                }
            }
            let _ = self.inner.ctx.clear_kv_cache_seq(None, None, None);
            decode_tokens_chunked(&mut self.inner.ctx, &mut self.batch, &self.prefix_tokens, 0, false)?;
            self.prefix_cached = true;
            Ok(false)
        }

        /// Инференс Qwen3 tool-calling с повторным использованием KV-кэша `[0..prefix_len]`
        /// и жёсткой GBNF-грамматикой.
        pub fn infer_tool_call(
            &mut self,
            user_text_ru: &str,
            max_tokens_override: Option<u32>,
        ) -> Result<NativeInferOutput, CoreError> {
            let total_start = Instant::now();
            let kv_partial_clear_ok = self.ensure_prefix_cached()?;

            let suffix = format!(
                "<|im_start|>user\n{}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n{}",
                user_text_ru.trim(),
                TOOL_JSON_PREFILL
            );
            let suffix_tokens = self
                .inner
                .model()
                .vocab()
                .tokenize(suffix.as_bytes(), false, true);

            let prefix_len = self.prefix_tokens.len();
            let used_prompt = prefix_len + suffix_tokens.len();
            if used_prompt + 8 >= self.n_ctx as usize {
                return Err(CoreError::CommandNotUnderstood {
                    reason: "Текст сообщения превышает допустимый размер локального контекста"
                        .to_string(),
                });
            }

            let prompt_start = Instant::now();
            let last_logits_idx = decode_tokens_chunked(
                &mut self.inner.ctx,
                &mut self.batch,
                &suffix_tokens,
                prefix_len as i32,
                true,
            )?;
            let prompt_ms = prompt_start.elapsed().as_millis() as u32;

            let max_tokens = max_tokens_override
                .unwrap_or(self.max_tokens_default)
                .min((self.n_ctx as usize - used_prompt - 1) as u32)
                .max(8);

            let gen_start = Instant::now();
            let (raw_suffix, generated_tokens) = self.sample_loop(
                used_prompt as i32,
                last_logits_idx,
                Some(gbnf_ru_tool_call_suffix_grammar()),
                max_tokens,
                0.0,
            )?;
            let raw_text = strip_stray_think_tags(&format!("{TOOL_JSON_PREFILL}{raw_suffix}"));
            let gen_ms = gen_start.elapsed().as_millis() as u32;
            let total_ms = total_start.elapsed().as_millis() as u32;
            let rss_bytes = current_rss_bytes();
            let prompt_tokens = suffix_tokens.len() as u32;

            self.telemetry.record_turn(
                kv_partial_clear_ok,
                prompt_tokens,
                generated_tokens,
                gen_ms,
            );

            self.last_stats = LlmRuntimeStats {
                model_id: self.model_id.clone(),
                model_size_bytes: self.model_size_bytes,
                n_ctx: self.n_ctx,
                kv_cache_type: "K:Q8_0/V:F16".to_string(),
                prefix_tokens_cached: prefix_len as u32,
                last_prompt_ms: prompt_ms,
                last_gen_ms: gen_ms,
                last_total_ms: total_ms,
                last_rss_bytes: rss_bytes,
                last_prompt_tokens: self.telemetry.last_prompt_tokens,
                last_generated_tokens: self.telemetry.last_generated_tokens,
                last_decode_tok_per_sec: self.telemetry.last_decode_tok_per_sec,
                last_kv_partial_clear_ok: self.telemetry.last_partial_clear_ok,
                kv_fallback_count: self.telemetry.kv_fallback_count,
                kv_total_turns: self.telemetry.kv_total_turns,
                kv_fallback_rate: self.telemetry.kv_fallback_rate(),
            };

            eprintln!(
                "{}",
                self.telemetry.format_structured_log(
                    "tool_call",
                    &self.model_id,
                    prompt_ms,
                    gen_ms,
                    total_ms,
                    rss_bytes,
                )
            );

            Ok(NativeInferOutput {
                raw_text,
                prompt_ms,
                gen_ms,
                total_ms,
                prompt_tokens,
                generated_tokens,
                decode_tok_per_sec: self.telemetry.last_decode_tok_per_sec,
                kv_partial_clear_ok,
                rss_bytes,
            })
        }

        fn rewarm_prefix_kv(&mut self) {
            let _ = self.inner.ctx.clear_kv_cache_seq(None, None, None);
            self.prefix_cached = decode_tokens_chunked(
                &mut self.inner.ctx,
                &mut self.batch,
                &self.prefix_tokens,
                0,
                false,
            )
            .is_ok();
        }

        /// Универсальный одиночный инференс (для `rephrase_chat_item_ru` или кастомной грамматики).
        /// После вызова немедленно восстанавливает KV-кэш системного префикса, чтобы следующий tool-call не терял prefill.
        pub fn infer_standalone(
            &mut self,
            prompt_text: &str,
            grammar_opt: Option<&str>,
            max_tokens_override: Option<u32>,
        ) -> Result<NativeInferOutput, CoreError> {
            let total_start = Instant::now();
            self.prefix_cached = false;
            let _ = self.inner.ctx.clear_kv_cache_seq(None, None, None);

            let chat_prompt = format!(
                "<|im_start|>user\n{}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n",
                prompt_text.trim()
            );
            let prompt_tokens = self
                .inner
                .model()
                .vocab()
                .tokenize(chat_prompt.as_bytes(), false, true);

            if prompt_tokens.len() + 8 >= self.n_ctx as usize {
                self.rewarm_prefix_kv();
                return Err(CoreError::CommandNotUnderstood {
                    reason: "Промпт превышает допустимый размер контекста модели".to_string(),
                });
            }

            let prompt_start = Instant::now();
            let last_logits_idx = match decode_tokens_chunked(
                &mut self.inner.ctx,
                &mut self.batch,
                &prompt_tokens,
                0,
                true,
            ) {
                Ok(idx) => idx,
                Err(e) => {
                    self.rewarm_prefix_kv();
                    return Err(e);
                }
            };
            let prompt_ms = prompt_start.elapsed().as_millis() as u32;

            let max_tokens = max_tokens_override
                .unwrap_or(self.max_tokens_default)
                .min((self.n_ctx as usize - prompt_tokens.len() - 1) as u32)
                .max(8);

            let gen_start = Instant::now();
            let sample_res = self.sample_loop(
                prompt_tokens.len() as i32,
                last_logits_idx,
                grammar_opt.filter(|g| !g.trim().is_empty()),
                max_tokens,
                self.temperature_default,
            );
            let gen_ms = gen_start.elapsed().as_millis() as u32;
            let total_ms = total_start.elapsed().as_millis() as u32;
            let rss_bytes = current_rss_bytes();

            self.rewarm_prefix_kv();

            let (raw_text, generated_tokens) = sample_res?;
            let raw_text = strip_stray_think_tags(&raw_text);
            let prompt_tok_count = prompt_tokens.len() as u32;

            self.telemetry
                .record_turn(false, prompt_tok_count, generated_tokens, gen_ms);

            self.last_stats.last_prompt_ms = prompt_ms;
            self.last_stats.last_gen_ms = gen_ms;
            self.last_stats.last_total_ms = total_ms;
            self.last_stats.last_rss_bytes = rss_bytes;
            self.telemetry.apply_to_stats(&mut self.last_stats);

            eprintln!(
                "{}",
                self.telemetry.format_structured_log(
                    "standalone",
                    &self.model_id,
                    prompt_ms,
                    gen_ms,
                    total_ms,
                    rss_bytes,
                )
            );

            Ok(NativeInferOutput {
                raw_text,
                prompt_ms,
                gen_ms,
                total_ms,
                prompt_tokens: prompt_tok_count,
                generated_tokens,
                decode_tok_per_sec: self.telemetry.last_decode_tok_per_sec,
                kv_partial_clear_ok: false,
                rss_bytes,
            })
        }

        fn sample_loop(
            &mut self,
            start_pos: i32,
            first_logits_idx: i32,
            grammar_opt: Option<&str>,
            max_tokens: u32,
            temperature: f32,
        ) -> Result<(String, u32), CoreError> {
            let model: &LlamaModel = self.inner._model.as_ref();
            let ctx: &mut LlamaContext<'static> = &mut self.inner.ctx;
            let batch: &mut LlamaBatch<'static> = &mut self.batch;
            let vocab = model.vocab();
            let n_ctx_i32 = self.n_ctx as i32;

            let mut sampler = if let Some(grammar) = grammar_opt {
                if grammar == gbnf_ru_tool_call_suffix_grammar() && temperature <= 0.01 {
                    // Быстрый путь: клонируем прекомпилированную цепочку сэмплеров (GBNF + greedy).
                    // `LlamaSampler::clone` вызывает `llama_grammar_clone_impl` без повторного парсинга GBNF-текста.
                    self.tool_chain_sampler.clone()
                } else {
                    let g_sampler = if grammar == gbnf_ru_tool_call_suffix_grammar() {
                        self.tool_grammar_sampler.clone()
                    } else {
                        LlamaSampler::grammar(model, grammar, "root").map_err(|e| {
                            CoreError::ConfigError {
                                reason: format!("Невалидная GBNF-грамматика: {e}"),
                            }
                        })?
                    };
                    if temperature <= 0.01 {
                        LlamaSampler::chain([g_sampler, LlamaSampler::greedy()], true)
                    } else {
                        LlamaSampler::chain(
                            [
                                g_sampler,
                                LlamaSampler::top_k(64),
                                LlamaSampler::temp(temperature),
                                LlamaSampler::dist(42),
                            ],
                            true,
                        )
                    }
                }
            } else if temperature <= 0.01 {
                LlamaSampler::chain([LlamaSampler::greedy()], true)
            } else {
                LlamaSampler::chain(
                    [
                        LlamaSampler::top_k(64),
                        LlamaSampler::temp(temperature),
                        LlamaSampler::dist(42),
                    ],
                    true,
                )
            };

            let mut out_bytes: Vec<u8> = Vec::with_capacity(max_tokens as usize * 4);
            let mut pos = start_pos;
            let mut generated = 0u32;

            // `sample` в llama.cpp сам применяет и фиксирует (`accept`) выбранный токен.
            let mut next_tok = sampler.sample(ctx, first_logits_idx);

            while generated < max_tokens {
                if vocab.is_eog(next_tok) {
                    break;
                }
                if !vocab.is_control(next_tok) {
                    let piece = vocab.token_to_piece(next_tok, false, None);
                    out_bytes.extend_from_slice(&piece);
                }
                generated += 1;

                if generated >= max_tokens || pos + 1 >= n_ctx_i32 {
                    break;
                }

                batch.clear();
                batch
                    .add(next_tok, pos, &[0], true)
                    .map_err(|e| CoreError::ConfigError {
                        reason: format!("Ошибка batch.add: {e}"),
                    })?;
                ctx.decode(batch).map_err(|e| CoreError::ConfigError {
                    reason: format!("Ошибка decode токена: {e}"),
                })?;
                pos += 1;
                next_tok = sampler.sample(ctx, 0);
            }

            let text = String::from_utf8_lossy(&out_bytes).trim().to_string();
            Ok((text, generated))
        }
    }

    fn decode_tokens_chunked(
        ctx: &mut LlamaContext<'_>,
        batch: &mut LlamaBatch<'_>,
        tokens: &[LlamaToken],
        start_pos: i32,
        logits_last: bool,
    ) -> Result<i32, CoreError> {
        if tokens.is_empty() {
            return Err(CoreError::ConfigError {
                reason: "Пустой список токенов для decode".to_string(),
            });
        }
        let mut last_chunk_len = 0usize;
        let total = tokens.len();
        let mut offset = 0usize;
        while offset < total {
            let end = (offset + CHUNK_BATCH_SIZE).min(total);
            let chunk = &tokens[offset..end];
            last_chunk_len = chunk.len();
            batch.clear();
            for (i, &tok) in chunk.iter().enumerate() {
                let global_idx = offset + i;
                let want_logits = logits_last && global_idx + 1 == total;
                batch
                    .add(tok, start_pos + global_idx as i32, &[0], want_logits)
                    .map_err(|e| CoreError::ConfigError {
                        reason: format!("Ошибка batch.add: {e}"),
                    })?;
            }
            ctx.decode(batch).map_err(|e| CoreError::ConfigError {
                reason: format!("Ошибка decode батча ({offset}..{end}): {e}"),
            })?;
            offset = end;
        }
        Ok((last_chunk_len.saturating_sub(1)) as i32)
    }
}

#[cfg(not(feature = "llm"))]
mod native_impl {
    use super::*;

    pub struct LlamaCppRuntime;

    impl LlamaCppRuntime {
        pub fn load(
            _model_path: &str,
            _model_id: String,
            _params: &LlmParams,
        ) -> Result<Self, CoreError> {
            Err(CoreError::ConfigError {
                reason: "Поддержка нативной LLM отключена (cargo feature `llm`)".to_string(),
            })
        }

        pub fn info(&self) -> LlmInfo {
            LlmInfo {
                model_id: String::new(),
                prompt_version: PROMPT_QWEN3_TOOL_VERSION.to_string(),
                n_ctx: 0,
            }
        }

        pub fn stats(&self) -> LlmRuntimeStats {
            LlmRuntimeStats {
                model_id: String::new(),
                model_size_bytes: 0,
                n_ctx: 0,
                kv_cache_type: "K:Q8_0/V:F16".to_string(),
                prefix_tokens_cached: 0,
                last_prompt_ms: 0,
                last_gen_ms: 0,
                last_total_ms: 0,
                last_rss_bytes: 0,
                last_prompt_tokens: 0,
                last_generated_tokens: 0,
                last_decode_tok_per_sec: 0.0,
                last_kv_partial_clear_ok: true,
                kv_fallback_count: 0,
                kv_total_turns: 0,
                kv_fallback_rate: 0.0,
            }
        }

        pub fn model_id(&self) -> &str {
            ""
        }

        pub fn infer_tool_call(
            &mut self,
            _user_text_ru: &str,
            _max_tokens_override: Option<u32>,
        ) -> Result<NativeInferOutput, CoreError> {
            Err(CoreError::ModelNotLoaded)
        }

        pub fn infer_standalone(
            &mut self,
            _prompt_text: &str,
            _grammar_opt: Option<&str>,
            _max_tokens_override: Option<u32>,
        ) -> Result<NativeInferOutput, CoreError> {
            Err(CoreError::ModelNotLoaded)
        }
    }
}

pub use native_impl::LlamaCppRuntime;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_thread_split_honors_explicit_batch_or_falls_back() {
        let fallback = LlmParams {
            n_ctx: 1024,
            n_threads: 4,
            n_threads_batch: 0,
            max_tokens: 64,
            temperature: 0.0,
        };
        assert_eq!(resolve_thread_split(&fallback, 8), (4, 6));

        let explicit = LlmParams {
            n_ctx: 1024,
            n_threads: 2,
            n_threads_batch: 5,
            max_tokens: 64,
            temperature: 0.0,
        };
        assert_eq!(resolve_thread_split(&explicit, 8), (2, 5));
    }
}
