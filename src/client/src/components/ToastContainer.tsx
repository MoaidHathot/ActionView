import { Bell, X } from 'lucide-react';
import type { Toast } from '../hooks/useToasts';

interface ToastContainerProps {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="toast-container">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast">
          <div className="toast-icon">
            <Bell size={14} />
          </div>
          <div className="toast-body">
            <div className="toast-title">
              {toast.entries.length === 1
                ? 'New entry received'
                : `${toast.entries.length} new entries received`}
            </div>
            <div className="toast-message">
              {toast.entries.map((e) => e.title).join(', ')}
            </div>
          </div>
          <button className="toast-close" onClick={() => onDismiss(toast.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
