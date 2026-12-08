import { isAuthRetryableFetchError, type AuthError } from '@supabase/supabase-js'

/** The waits between sign-in attempts when Supabase cannot be reached: three tries over about four seconds. */
export const SIGN_IN_RETRY_DELAYS_MS: ReadonlyArray<number> = [1000, 3000]

/**
 * Shown in place of the browser's "NetworkError when attempting to fetch
 * resource", which reads like the user's own connection is at fault.
 */
export const SIGN_IN_UNREACHABLE_MESSAGE =
  'Could not reach the sign-in service. It may be briefly unavailable; try again in a minute.'

type SignInAttempt = () => Promise<{ error: AuthError | null }>

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Runs a sign-in, retrying only when supabase-js reports the request never
 * got a usable answer (a blocked or failed fetch, or a 502/503/504). A
 * rejected password throws its own message at once and is never retried.
 */
export const signInWithRetry = async ({
  attempt,
  delays = SIGN_IN_RETRY_DELAYS_MS,
  sleep = wait,
}: {
  attempt: SignInAttempt
  delays?: ReadonlyArray<number>
  sleep?: (ms: number) => Promise<void>
}): Promise<void> => {
  const { error } = await attempt()
  if (!error) {
    return
  }
  if (!isAuthRetryableFetchError(error)) {
    throw new Error(error.message)
  }
  const [next, ...rest] = delays
  if (next === undefined) {
    throw new Error(SIGN_IN_UNREACHABLE_MESSAGE)
  }
  await sleep(next)
  return signInWithRetry({ attempt, delays: rest, sleep })
}
