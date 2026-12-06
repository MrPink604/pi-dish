import type { ApiRequest, HostEndpoint } from './api-client';
import type { SessionState } from './session-state';
import type { ExtensionSession } from './extension-dialogs';
import { createExtensionDialogs } from './extension-dialogs';
import { createExtensionDisplay } from './extension-display';
import { decodeExtensionRequest } from './extension-ui-data';
export function createExtensionUI(options: {
  document: Document; sessionState: SessionState; storage: Pick<Storage, 'getItem' | 'setItem'>;
  request: ApiRequest; host: (id: string | null) => HostEndpoint | null; status: (message: string, type?: string) => void;
  /** A harness version notice belongs on the harness chip, not in the status strip. */
  harnessNotice: (text: string) => void;
}) {
  const { document, sessionState } = options;
  const display = createExtensionDisplay(options), dialogs = createExtensionDialogs({ ...options, toast: display.toast });
  let disposed = false;
  function handle(value: unknown, session: ExtensionSession) {
    const selected = sessionState.currentSession;
    if (disposed || !selected || selected.id !== session.id || (selected.host || null) !== session.host) return;
    const request = decodeExtensionRequest(value); if (!request) return;
    switch (request.method) {
      case 'notify': display.toast(request.message, request.notifyType); break;
      case 'setWidget': display.widget(request.widgetKey, request.widgetLines, request.widgetPlacement); break;
      // `agy-version` is what relays from before `harness-version` still send.
      case 'setStatus':
        if (request.statusKey === 'harness-version' || request.statusKey === 'agy-version') options.harnessNotice(request.statusText);
        else display.status(request.statusKey, request.statusText);
        break;
      case 'setTitle': document.title = request.title || 'pi-dish'; break;
      case 'set_editor_text': {
        const input = document.getElementById('promptInput') as HTMLTextAreaElement | null;
        if (input) { input.value = request.text; input.dispatchEvent(new Event('input')); } break;
      }
      case 'select': case 'confirm': case 'input': case 'editor': case 'ask': case 'form': case 'auth': dialogs.show(request, session); break;
      default: display.toast(`[${request.method}] ${JSON.stringify(request).slice(0, 200)}`, 'info');
    }
  }
  return { handle, toast: display.toast, clear() { if (!disposed) { display.clear(); dialogs.detach(); options.harnessNotice(''); } },
    resolve: dialogs.resolved, reconcile: dialogs.reconcile, end: dialogs.removeSession,
    dispose() { disposed = true; display.dispose(); dialogs.dispose(); },
  };
}
