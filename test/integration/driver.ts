/**
 * Operates the window of a real VS Code like a user: keys, mouse clicks and the
 * text on screen, through the DevTools protocol. VS Code refuses dialogs in
 * extension host tests, so this is the only way to answer them.
 */
import { ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface Socket {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: (() => void) | null;
}

const TIMEOUT_MS = 20_000;
const KEYS: Record<string, [code: string, virtual: number, text?: string]> = {
  Enter: ['Enter', 13, '\r'],
  Escape: ['Escape', 27],
  F1: ['F1', 112],
  End: ['End', 35],
  a: ['KeyA', 65],
  h: ['KeyH', 72],
  p: ['KeyP', 80],
  q: ['KeyQ', 81],
  r: ['KeyR', 82],
  s: ['KeyS', 83],
  w: ['KeyW', 87],
  '.': ['Period', 190],
  ',': ['Comma', 188]
};

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Window {
  private id = 0;
  private readonly waiting = new Map<number, { resolve(value: never): void; reject(error: Error): void }>();

  private constructor(
    private readonly process: ChildProcess,
    private readonly socket: Socket,
    private readonly port: string
  ) {
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      const call = this.waiting.get(id);
      this.waiting.delete(id);
      if (error) call?.reject(new Error(error.message));
      else call?.resolve(result as never);
    };
    socket.onclose = () => {
      for (const call of this.waiting.values()) call.reject(new Error('The window was closed.'));
      this.waiting.clear();
    };
  }

  static async open(executable: string, args: string[], userData: string): Promise<Window> {
    // Port 0: VS Code picks a free one and writes it down.
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, [...args, '--user-data-dir', userData, '--remote-debugging-port=0', '--no-sandbox', '--disable-gpu-sandbox', '--disable-updates'], { env, stdio: 'ignore' });
    const portFile = path.join(userData, 'DevToolsActivePort');
    try {
      let port = '';
      const target = await until(async () => {
        port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
        return (await targets(port)).find((page) => page.type === 'page' && page.url.includes('workbench'));
      }, 'the window opens', 60_000);
      return new Window(child, await connect(target), port);
    } catch (error) {
      child.kill();
      throw error;
    }
  }

  async close(): Promise<void> {
    const exited = new Promise((resolve) => this.process.once('exit', resolve));
    void this.call('Browser.close').catch(() => undefined);
    await Promise.race([exited, pause(10_000).then(() => this.process.kill())]);
    // Helper processes keep files open a little longer.
    await pause(1000);
  }

  private call<T>(method: string, params: object = {}): Promise<T> {
    this.id += 1;
    const id = this.id;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.call<{ result: { value: T }; exceptionDetails?: { text: string } }>('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(`${exceptionDetails.text}: ${expression}`);
    return result.value;
  }

  async screenshot(file: string): Promise<void> {
    const { data } = await this.call<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }

  // ------------------------------------------------------------------- input

  async press(key: string, ctrl = false, alt = false): Promise<void> {
    const [code, virtual, text] = KEYS[key];
    const event = { key, code, windowsVirtualKeyCode: virtual, modifiers: (alt ? 1 : 0) + (!ctrl ? 0 : process.platform === 'darwin' ? 4 : 2) };
    await this.call('Input.dispatchKeyEvent', { type: text && !ctrl ? 'keyDown' : 'rawKeyDown', ...event, ...(text && !ctrl ? { text } : {}) });
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  }

  async write(text: string): Promise<void> {
    await this.call('Input.insertText', { text });
  }

  /** Clicks the visible element that matches `selector` and contains `text`. */
  async click(selector: string, text = ''): Promise<void> {
    const find = `(() => {
      const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) => element.getClientRects().length > 0 && element.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)}));
      if (!item) return undefined;
      item.scrollIntoView({ block: 'nearest' });
      const box = item.getBoundingClientRect();
      return [box.x + Math.min(box.width / 2, 60), box.y + box.height / 2];
    })()`;
    // An element that is still moving would be missed.
    let last = '';
    const [x, y] = await until(async () => {
      const at = await this.evaluate<[number, number] | undefined>(find);
      const same = at !== undefined && JSON.stringify(at) === last;
      last = JSON.stringify(at);
      return same ? at : undefined;
    }, `"${text}" (${selector}) can be clicked`);
    await this.clickAt(x, y);
  }

  private async clickAt(x: number, y: number): Promise<void> {
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await this.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }

  // ------------------------------------------------------------------ webviews

  /** Webviews are pages of their own. Runs `expression`, which can use `page`, in all of them. */
  private async inWebviews<T>(expression: string): Promise<{ url: string; value: T }[]> {
    const results: { url: string; value: T }[] = [];
    for (const target of (await targets(this.port)).filter((item) => item.url.startsWith('vscode-webview:'))) {
      const socket = await connect(target);
      try {
        const answer = new Promise<T | undefined>((resolve) => {
          socket.onmessage = ({ data }) => resolve(JSON.parse(data).result?.result?.value);
          socket.onclose = () => resolve(undefined);
        });
        const code = `(() => { const page = document.querySelector('iframe#active-frame')?.contentDocument; return page?.body ? ${expression} : undefined; })()`;
        socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: code, returnByValue: true } }));
        const value = await answer;
        if (value !== undefined) results.push({ url: target.url, value });
      } finally {
        socket.close();
      }
    }
    return results;
  }

  seeInPanel(text: string): Promise<string> {
    return until(async () => (await this.inWebviews<string>('page.body.innerText')).find(({ value }) => value.includes(text))?.value, `"${text}" is shown in a panel`);
  }

  async clickInPanel(link: string): Promise<void> {
    const find = `(() => {
      const item = [...page.querySelectorAll('a')].find((element) => element.textContent === ${JSON.stringify(link)});
      item?.scrollIntoView({ block: 'nearest' });
      const box = item?.getBoundingClientRect();
      return box && box.width > 0 ? [box.x + box.width / 2, box.y + box.height / 2] : undefined;
    })()`;
    let last = '';
    const [x, y] = await until(async () => {
      const [found] = await this.inWebviews<[number, number]>(find);
      const frame = found && (await this.evaluate<[number, number] | undefined>(`(() => {
        const box = [...document.querySelectorAll('iframe')].find((item) => item.src === ${JSON.stringify(found.url)})?.getBoundingClientRect();
        return box && box.width > 0 ? [box.x, box.y] : undefined;
      })()`));
      const at: [number, number] | undefined = frame && [frame[0] + found.value[0], frame[1] + found.value[1]];
      const same = at !== undefined && JSON.stringify(at) === last;
      last = JSON.stringify(at);
      return same ? at : undefined;
    }, `the link "${link}" can be clicked`);
    await this.clickAt(x, y);
  }

  // ------------------------------------------------------------- VS Code parts

  text(selector: string): Promise<string> {
    return this.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter((element) => element.getClientRects().length > 0).map((element) => element.innerText).join('\\n').replace(/\\u00a0/g, ' ')`);
  }

  async see(selector: string, text: string): Promise<string> {
    return until(async () => {
      const shown = await this.text(selector);
      return shown.includes(text) ? shown : undefined;
    }, `"${text}" is shown in ${selector}`);
  }

  async gone(selector: string, timeout = TIMEOUT_MS): Promise<void> {
    await until(async () => (await this.evaluate<boolean>(`![...document.querySelectorAll(${JSON.stringify(selector)})].some((element) => element.getClientRects().length > 0)`)) || undefined, `${selector} disappears`, timeout);
  }

  /** Goes back to this window when another one was opened. */
  async activate(): Promise<void> {
    await this.call('Page.bringToFront');
  }

  /** Runs a command from the command palette. */
  async command(title: string, attempts = 5): Promise<void> {
    const open = async () => (await this.evaluate<boolean>(`[...document.querySelectorAll('.quick-input-widget input')].some((input) => input.getClientRects().length > 0 && input.value === '>')`)) || undefined;
    await until(async () => {
      // A window that has just opened does not listen to keys yet.
      await this.press('F1');
      return until(open, 'the command palette is open', 1500);
    }, 'the command palette opens');
    await this.write(title);
    // The list is fixed while it is open, and the commands appear with the extension.
    const found = await until(async () => (await this.text('.quick-input-list .monaco-list-row')).includes(title) || undefined, title, 2000).catch(() => false);
    if (found) return this.pick(title);
    if (attempts === 0) throw new Error(`The command "${title}" is not offered.`);
    await this.press('Escape');
    await this.gone('.quick-input-widget');
    return this.command(title, attempts - 1);
  }

  async pick(entry: string): Promise<void> {
    await this.click('.quick-input-list .monaco-list-row', entry);
  }

  /** Types into the open input box and confirms it. */
  async answer(prompt: string, text: string): Promise<void> {
    await this.see('.quick-input-widget', prompt);
    await this.press('a', true);
    await this.write(text);
    await this.press('Enter');
  }

  /** The text of the open dialog, which must contain `text`. */
  dialog(text: string): Promise<string> {
    return this.see('.monaco-dialog-box', text);
  }

  async choose(button: string): Promise<void> {
    await this.click('.monaco-dialog-box .monaco-button', button);
    await this.gone('.monaco-dialog-box');
  }

  async cancelDialog(): Promise<void> {
    await this.press('Escape');
    await this.gone('.monaco-dialog-box');
  }

  async clickNotification(button: string): Promise<void> {
    await this.click('.notifications-toasts .monaco-button', button);
  }
}

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

async function targets(port: string): Promise<Target[]> {
  return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Target[];
}

async function connect(target: Target): Promise<Socket> {
  const socket: Socket = new (globalThis as unknown as { WebSocket: new (url: string) => Socket }).WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = resolve;
    socket.onclose = () => reject(new Error('The window did not answer.'));
  });
  return socket;
}

export async function until<T>(check: () => Promise<T | undefined> | T | undefined, label: string, timeout = TIMEOUT_MS): Promise<T> {
  const end = Date.now() + timeout;
  let failure: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined) return value;
      failure = undefined;
    } catch (error) {
      failure = error;
    }
    if (Date.now() > end) throw new Error(`Timed out waiting until ${label}.${failure ? ` ${(failure as Error).message}` : ''}`);
    await pause(100);
  }
}
