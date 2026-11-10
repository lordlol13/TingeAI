//! Нативный рантайм локальной LLM Qwen3-1.7B на базе `llama-cpp-2` (§2.6, F6.1–F6.10).
//!
//! Оптимизации под мобильные ограничения (RAM ~1.5–2 GB, латентность <1s):
//! - `use_mmap = true`, `use_mlock = false` — веса Q4_K_M отображаются с диска по страницам без копирования в кучу.
//! - Квантованный KV-кэш `Q8_0` (`n_ctx = 768` по умолчанию) для минимального расхода ОЗУ.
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
    pub rss_bytes: u64,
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
    const DEFAULT_N_THREADS: u32 = 4;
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
        last_stats: LlmRuntimeStats,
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
            let n_threads = if params.n_threads == 0 {
                DEFAULT_N_THREADS
            } else {
                params.n_threads.clamp(1, 16)
            };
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
                .with_n_threads(n_threads as i32)
                .with_n_threads_batch(n_threads as i32)
                .with_type_k(KvCacheType::F16)
                .with_type_v(KvCacheType::F16)
                // 0 = LLAMA_FLASH_ATTN_TYPE_DISABLED: нативные SIMD dot-kernels CPU быстрее эмуляции FA для малых n_ctx.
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
            let stats = LlmRuntimeStats {
                model_id: model_id.clone(),
                model_size_bytes,
                n_ctx,
                kv_cache_type: "F16".to_string(),
                prefix_tokens_cached: prefix_tokens.len() as u32,
                last_prompt_ms: 0,
                last_gen_ms: 0,
                last_total_ms: 0,
                last_rss_bytes: rss_now,
            };

            Ok(Self {
                inner,
                model_id,
                model_size_bytes,
                n_ctx,
                max_tokens_default,
                temperature_default: params.temperature,
                prefix_tokens,
                prefix_cached: true,
                last_stats: stats,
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

        fn ensure_prefix_cached(&mut self, batch: &mut LlamaBatch<'_>) -> Result<(), CoreError> {
            let prefix_len = self.prefix_tokens.len() as u32;
            if self.prefix_cached {
                let partial_ok = self
                    .inner
                    .ctx
                    .clear_kv_cache_seq(Some(0), Some(prefix_len), None)
                    .unwrap_or(false);
                if partial_ok {
                    return Ok(());
                }
            }
            let _ = self.inner.ctx.clear_kv_cache_seq(None, None, None);
            decode_tokens_chunked(&mut self.inner.ctx, batch, &self.prefix_tokens, 0, false)?;
            self.prefix_cached = true;
            Ok(())
        }

        /// Инференс Qwen3 tool-calling с повторным использованием KV-кэша `[0..prefix_len]`
        /// и жёсткой GBNF-грамматикой.
        pub fn infer_tool_call(
            &mut self,
            user_text_ru: &str,
            max_tokens_override: Option<u32>,
        ) -> Result<NativeInferOutput, CoreError> {
            let total_start = Instant::now();
            let mut batch = LlamaBatch::new(CHUNK_BATCH_SIZE, 1);
            self.ensure_prefix_cached(&mut batch)?;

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
                &mut batch,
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
                &mut batch,
                used_prompt as i32,
                last_logits_idx,
                Some(gbnf_ru_tool_call_suffix_grammar()),
                max_tokens,
                0.0,
            )?;
            let raw_text = format!("{TOOL_JSON_PREFILL}{raw_suffix}");
            let gen_ms = gen_start.elapsed().as_millis() as u32;
            let total_ms = total_start.elapsed().as_millis() as u32;
            let rss_bytes = current_rss_bytes();

            self.last_stats = LlmRuntimeStats {
                model_id: self.model_id.clone(),
                model_size_bytes: self.model_size_bytes,
                n_ctx: self.n_ctx,
                kv_cache_type: "F16".to_string(),
                prefix_tokens_cached: prefix_len as u32,
                last_prompt_ms: prompt_ms,
                last_gen_ms: gen_ms,
                last_total_ms: total_ms,
                last_rss_bytes: rss_bytes,
            };

            Ok(NativeInferOutput {
                raw_text,
                prompt_ms,
                gen_ms,
                total_ms,
                prompt_tokens: suffix_tokens.len() as u32,
                generated_tokens,
                rss_bytes,
            })
        }

        /// Универсальный одиночный инференс (для `rephrase_chat_item_ru` или кастомной грамматики).
        /// После вызова сбрасывает флаг кэша системного префикса, чтобы следующий tool-call перестроил KV.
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
                return Err(CoreError::CommandNotUnderstood {
                    reason: "Промпт превышает допустимый размер контекста модели".to_string(),
                });
            }

            let mut batch = LlamaBatch::new(CHUNK_BATCH_SIZE, 1);
            let prompt_start = Instant::now();
            let last_logits_idx =
                decode_tokens_chunked(&mut self.inner.ctx, &mut batch, &prompt_tokens, 0, true)?;
            let prompt_ms = prompt_start.elapsed().as_millis() as u32;

            let max_tokens = max_tokens_override
                .unwrap_or(self.max_tokens_default)
                .min((self.n_ctx as usize - prompt_tokens.len() - 1) as u32)
                .max(8);

            let gen_start = Instant::now();
            let (raw_text, generated_tokens) = self.sample_loop(
                &mut batch,
                prompt_tokens.len() as i32,
                last_logits_idx,
                grammar_opt.filter(|g| !g.trim().is_empty()),
                max_tokens,
                self.temperature_default,
            )?;
            let gen_ms = gen_start.elapsed().as_millis() as u32;
            let total_ms = total_start.elapsed().as_millis() as u32;
            let rss_bytes = current_rss_bytes();

            self.last_stats.last_prompt_ms = prompt_ms;
            self.last_stats.last_gen_ms = gen_ms;
            self.last_stats.last_total_ms = total_ms;
            self.last_stats.last_rss_bytes = rss_bytes;

            Ok(NativeInferOutput {
                raw_text,
                prompt_ms,
                gen_ms,
                total_ms,
                prompt_tokens: prompt_tokens.len() as u32,
                generated_tokens,
                rss_bytes,
            })
        }

        fn sample_loop(
            &mut self,
            batch: &mut LlamaBatch<'_>,
            start_pos: i32,
            first_logits_idx: i32,
            grammar_opt: Option<&str>,
            max_tokens: u32,
            temperature: f32,
        ) -> Result<(String, u32), CoreError> {
            let model: &LlamaModel = self.inner._model.as_ref();
            let ctx: &mut LlamaContext<'static> = &mut self.inner.ctx;
            let vocab = model.vocab();
            let n_ctx_i32 = self.n_ctx as i32;

            let mut samplers = Vec::new();
            // Предварительный top_k(64) до GBNF сокращает перебор словаря с ~152k до 64 токенов на шаг.
            samplers.push(LlamaSampler::top_k(64));
            if let Some(grammar) = grammar_opt {
                let g_sampler = LlamaSampler::grammar(model, grammar, "root").map_err(|e| {
                    CoreError::ConfigError {
                        reason: format!("Невалидная GBNF-грамматика: {e}"),
                    }
                })?;
                samplers.push(g_sampler);
            }
            if temperature <= 0.01 {
                samplers.push(LlamaSampler::greedy());
            } else {
                samplers.push(LlamaSampler::temp(temperature));
                samplers.push(LlamaSampler::dist(42));
            }
            let mut sampler = LlamaSampler::chain(samplers, true);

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
                kv_cache_type: String::new(),
                prefix_tokens_cached: 0,
                last_prompt_ms: 0,
                last_gen_ms: 0,
                last_total_ms: 0,
                last_rss_bytes: 0,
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
