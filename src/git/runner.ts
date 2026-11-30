import { execFile } from 'node:child_process';

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface GitRunOptions {
  allowFailure?: boolean;
  timeout?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
}

export class GitError extends Error {
  constructor(
    readonly args: string[],
    readonly cwd: string,
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly stdout: string,
    readonly stderr: string,
    cause?: unknown,
  ) {
    super(
      `git ${args.join(' ')} failed` +
        (exitCode !== null ? ` (exit ${exitCode})` : '') +
        (signal ? ` (${signal})` : '') +
        (lastLines(stderr || stdout) ? `: ${lastLines(stderr || stdout)}` : ''),
    );
    this.name = 'GitError';
    this.cause = cause;
  }
}

export function lastLines(text: string, count = 4): string {
  const lines = text
    .trim()
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  return lines.slice(-count).join(' | ');
}

function quoteArg(arg: string): string {
  return /[\s"'$`\\]/.test(arg) ? JSON.stringify(arg) : arg;
}

export function formatCommand(args: string[]): string {
  return `$ git ${args.map(quoteArg).join(' ')}`;
}

export function runGit(args: string[], cwd: string, options: GitRunOptions = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      GIT_EDITOR: 'true',
      ...options.env,
    };
    execFile(
      'git',
      args,
      {
        cwd,
        env,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '');
        const err = String(stderr ?? '');
        if (error) {
          const execError = error as NodeJS.ErrnoException & {
            signal?: NodeJS.Signals | null;
          };
          const exitCode = typeof execError.code === 'number' ? execError.code : null;
          if (options.allowFailure) {
            resolve({ stdout: out, stderr: err, exitCode });
            return;
          }
          reject(
            new GitError(
              args,
              cwd,
              exitCode,
              execError.signal ?? null,
              out,
              err,
              error,
            ),
          );
          return;
        }
        resolve({ stdout: out, stderr: err, exitCode: 0 });
      },
    );
  });
}

/**
 * Thin, typed wrapper around the system git binary. It never shells out:
 * arguments go to execFile directly, so branch names cannot be interpreted
 * by a shell.
 */
export class GitClient {
  constructor(
    readonly root: string,
    private readonly log?: (line: string) => void,
  ) {}

  async run(args: string[], options: GitRunOptions = {}): Promise<GitResult> {
    this.log?.(formatCommand(args));
    try {
      const result = await runGit(args, this.root, options);
      if (result.exitCode !== 0 && result.stderr.trim()) {
        this.log?.(result.stderr.trim());
      }
      return result;
    } catch (error) {
      if (error instanceof GitError && error.stderr.trim()) {
        this.log?.(error.stderr.trim());
      }
      throw error;
    }
  }

  async runSafe(args: string[], options: GitRunOptions = {}): Promise<GitResult> {
    return this.run(args, { ...options, allowFailure: true });
  }

  async text(args: string[], options: GitRunOptions = {}): Promise<string> {
    const result = await this.run(args, options);
    return result.stdout.trim();
  }

  async tryText(args: string[], options: GitRunOptions = {}): Promise<string | null> {
    const result = await this.runSafe(args, options);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  }

  async ok(args: string[], options: GitRunOptions = {}): Promise<boolean> {
    const result = await this.runSafe(args, options);
    return result.exitCode === 0;
  }
}
