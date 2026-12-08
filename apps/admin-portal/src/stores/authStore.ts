import { create } from 'zustand'
import { signInWithRetry } from '@/lib/signInRetry'
import { supabase } from '@/lib/supabaseClient'

export type AuthStatus = 'loading' | 'signed-in' | 'signed-out'

type AuthState = {
  enabled: boolean
  status: AuthStatus
  email: string | null
  signIn: (credentials: { email: string; password: string }) => Promise<void>
  signOut: () => Promise<void>
}

export const useAuthStore = create<AuthState>(() => ({
  enabled: !!supabase,
  status: supabase ? 'loading' : 'signed-out',
  email: null,
  signIn: async ({ email, password }) => {
    const client = supabase
    if (!client) {
      return
    }
    await signInWithRetry({ attempt: () => client.auth.signInWithPassword({ email, password }) })
  },
  signOut: async () => {
    // Clear local session data even when Supabase has no session left or its
    // sign-out request fails. The auth subscription also covers remote expiry.
    useAuthStore.setState({ status: 'signed-out', email: null })
    if (supabase) {
      await supabase.auth.signOut()
    }
  },
}))

if (supabase) {
  supabase.auth.onAuthStateChange((_event, session) => {
    useAuthStore.setState({
      status: session ? 'signed-in' : 'signed-out',
      email: session?.user.email ?? null,
    })
  })
}
