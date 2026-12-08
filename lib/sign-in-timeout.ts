export class SignInTimeoutError extends Error {
  constructor() {
    super('Sign-in took too long. Reload this page and try again.');
    this.name = 'SignInTimeoutError';
  }
}

export async function withSignInTimeout<T>(request: Promise<T>, timeoutMs = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SignInTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
