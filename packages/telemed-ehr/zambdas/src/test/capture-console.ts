import { MockInstance, vi } from 'vitest';

const CONSOLE_METHODS = ['log', 'debug', 'info', 'warn', 'error', 'group', 'groupEnd'] as const;

function formatLogArg(arg: unknown): string {
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg instanceof Error) {
    return `${arg.name}: ${arg.message}`;
  }
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export interface CapturedLogs {
  text: () => string;
  restore: () => void;
}

export function captureConsole(): CapturedLogs {
  const lines: string[] = [];
  const spies: MockInstance[] = [];

  for (const method of CONSOLE_METHODS) {
    spies.push(
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(formatLogArg).join(' '));
      }),
    );
  }

  return {
    text: () => lines.join('\n'),
    restore: () => {
      for (const spy of spies) {
        spy.mockRestore();
      }
    },
  };
}
