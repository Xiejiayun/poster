import React, { useRef } from 'react';
import { useDialogFocus, type DialogCloseReason } from './dialog-focus.js';

export function DialogFrame({ label, className = '', role = 'dialog', onRequestClose, children, initialSelector, canDismiss = true }: {
  label: string; className?: string; role?: 'dialog' | 'alertdialog'; children: React.ReactNode;
  initialSelector?: string; canDismiss?: boolean; onRequestClose(reason: DialogCloseReason): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const focus = useDialogFocus({ container: panel, initialFocus: () => panel.current?.querySelector<HTMLElement>(initialSelector ?? 'button:not(:disabled)') ?? null, onRequestClose, canDismiss });
  return <div className="modal-backdrop" onPointerDown={focus.onPointerDown}><div ref={panel} tabIndex={-1} role={role} aria-modal="true" aria-label={label} className={className} onKeyDown={focus.onKeyDown}>{children}</div></div>;
}
