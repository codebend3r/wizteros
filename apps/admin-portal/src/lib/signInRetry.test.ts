import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { expect, test, vi } from '@/test/vi'
import {
  SIGN_IN_RETRY_DELAYS_MS,
  SIGN_IN_UNREACHABLE_MESSAGE,
  signInWithRetry,
} from '@/lib/signInRetry'

const unreachable = () => ({
  error: new AuthRetryableFetchError('NetworkError when attempting to fetch resource.', 0),
})

const rejected = () => ({
  error: new AuthApiError('Invalid login credentials', 400, 'invalid_credentials'),
})

const succeeded = () => ({ error: null })

test('resolves on the first try without waiting', async () => {
  const sleep = vi.fn(async (_ms: number) => {})
  await signInWithRetry({ attempt: async () => succeeded(), sleep })
  expect(sleep).not.toHaveBeenCalled()
})

test('throws a rejected password at once, without retrying', async () => {
  const attempt = vi.fn(async () => rejected())
  const sleep = vi.fn(async (_ms: number) => {})
  await expect(signInWithRetry({ attempt, sleep })).rejects.toThrow('Invalid login credentials')
  expect(attempt).toHaveBeenCalledTimes(1)
  expect(sleep).not.toHaveBeenCalled()
})

test('retries an unreachable service and succeeds once it answers', async () => {
  const answers = [unreachable(), unreachable(), succeeded()]
  const attempt = vi.fn(async () => answers.shift() ?? succeeded())
  const sleep = vi.fn(async (_ms: number) => {})
  await signInWithRetry({ attempt, sleep })
  expect(attempt).toHaveBeenCalledTimes(3)
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([...SIGN_IN_RETRY_DELAYS_MS])
})

test('gives up with a plain message once every retry is spent', async () => {
  const attempt = vi.fn(async () => unreachable())
  const sleep = vi.fn(async (_ms: number) => {})
  await expect(signInWithRetry({ attempt, sleep })).rejects.toThrow(SIGN_IN_UNREACHABLE_MESSAGE)
  expect(attempt).toHaveBeenCalledTimes(SIGN_IN_RETRY_DELAYS_MS.length + 1)
})
