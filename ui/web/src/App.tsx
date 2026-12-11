import { Component, type ErrorInfo, lazy, type ReactNode, Suspense, useCallback, useState } from 'react';
import { isNativeAndroidBridge } from './api/argonClient';
import { RealTiyinCoinImg } from './components/main/BankCardArtwork';
import { TiyinMainApp } from './components/main/TiyinMainApp';
import { detectDevicePlatform, DeviceShell } from './components/DeviceShell';

const ONBOARDING_DONE_KEY = 'tiyin_onboarding_done';

const LazyWelcomePart1View = lazy(() =>
  import('./components/WelcomePart1View').then((m) => ({ default: m.WelcomePart1View })),
);

type AppViewMode = 'main' | 'onboarding' | 'add-card';

class UiErrorBoundary extends Component<
  { children: ReactNode; onRecoverToWallet: () => void },
  { errorMessage: string | null }
> {
  state = { errorMessage: null as string | null };

  static getDerivedStateFromError(err: Error) {
    return { errorMessage: err?.message || 'Ошибка интерфейса' };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    try {
      window.__TIYIN_NATIVE__?.reportUiError?.(error.message || 'Render error');
    } catch {
      // Ignore bridge error
    }
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="flex h-dvh w-screen flex-col items-center justify-center bg-[#FAFAFC] px-6 text-center">
          <p className="text-[17px] font-semibold text-[#111114]">Не удалось отобразить экран</p>
          <p className="mt-2 max-w-[300px] text-[12.5px] text-[#71717A]">{this.state.errorMessage}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ errorMessage: null });
              this.props.onRecoverToWallet();
            }}
            className="mt-5 h-[44px] rounded-full bg-[#111114] px-6 text-[13.5px] font-medium text-white cursor-pointer"
          >
            Открыть кошелёк
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [platform] = useState(detectDevicePlatform);
  const isNativeAndroid = isNativeAndroidBridge();
  const [statusBarTone, setStatusBarTone] = useState<'dark' | 'light'>('dark');
  const [flowNonce, setFlowNonce] = useState(0);
  const [viewMode, setViewMode] = useState<AppViewMode>(() => {
    if (typeof window !== 'undefined' && window.localStorage.getItem(ONBOARDING_DONE_KEY) === '1') {
      return 'main';
    }
    return 'onboarding';
  });

  const handleEnterMainWallet = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
    }
    setViewMode('main');
  }, []);

  const handleOpenAddCard = useCallback(() => {
    setFlowNonce((n) => n + 1);
    setViewMode('add-card');
  }, []);

  const handleReplayOnboarding = useCallback(() => {
    setFlowNonce((n) => n + 1);
    setViewMode('onboarding');
  }, []);

  return (
    <UiErrorBoundary onRecoverToWallet={handleEnterMainWallet}>
      <main className="relative h-dvh w-screen overflow-hidden">
        {viewMode === 'main' ? (
          <DeviceShell
            platform={platform}
            statusBarTone={statusBarTone}
            backgroundClassName="bg-[#FAFAFC]"
            dataAttributes={{ 'data-onboarding-complete': '1' }}
          >
            <TiyinMainApp
              active
              platform={platform}
              isNativeAndroid={isNativeAndroid}
              onStatusBarToneChange={setStatusBarTone}
              onOpenAddCard={handleOpenAddCard}
              onReplayOnboarding={handleReplayOnboarding}
            />
          </DeviceShell>
        ) : (
          <Suspense
            fallback={
              <DeviceShell platform={platform} backgroundClassName="bg-[#FFFFFF]">
                <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
                  <RealTiyinCoinImg size={52} spinning />
                  <p className="text-[13px] font-medium text-[#71717A]">Загрузка 3D-сцены…</p>
                </div>
              </DeviceShell>
            }
          >
            <LazyWelcomePart1View
              key={`${viewMode}-${flowNonce}`}
              initialMode={viewMode === 'add-card' ? 'add-card' : 'onboarding'}
              onEnterMainWallet={handleEnterMainWallet}
            />
          </Suspense>
        )}
      </main>
    </UiErrorBoundary>
  );
}
