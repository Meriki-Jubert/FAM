import { Download, Share, X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export function PWAInstallButton({ variant = 'header' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;
  if (!isInstallable && !isIOS) return null;

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowIOSGuide(true);
  };

  const buttonClasses =
    variant === 'header'
      ? 'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-[#0F2942] px-3 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#173a5d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400 dark:focus-visible:outline-blue-400'
      : 'inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white transition-colors hover:bg-[#173a5d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400 dark:focus-visible:outline-blue-400';

  return (
    <>
      <button type="button" onClick={() => void handleClick()} className={buttonClasses}>
        {isIOS && !isInstallable ? (
          <Share className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        <span>{isIOS && !isInstallable ? 'Add to Home' : 'Install App'}</span>
      </button>

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-install-title"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <h2
                id="ios-install-title"
                className="text-lg font-semibold text-slate-900 dark:text-slate-100"
              >
                Install on iPhone or iPad
              </h2>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Close installation guide"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <ol className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              <li>
                1. Make sure you trust the home LAN HTTPS certificate on this device.
              </li>
              <li>
                2. Tap the <strong className="font-semibold text-slate-900 dark:text-slate-100">Share</strong> button in Safari&apos;s toolbar.
              </li>
              <li>
                3. Scroll down and tap <strong className="font-semibold text-slate-900 dark:text-slate-100">Add to Home Screen</strong>.
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="mt-6 min-h-[44px] w-full rounded-xl bg-slate-100 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
}
