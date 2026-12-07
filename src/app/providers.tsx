import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Toaster } from 'sonner'
import { AppStoreProvider } from './AppStore'
import { AuthProvider, useAuth } from '../features/auth/AuthProvider'

export function AppProviders({ children }: { children: ReactNode }) {
  return <AuthProvider><AccountProviders>{children}</AccountProviders></AuthProvider>
}

function AccountProviders({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  return <AccountStore key={user?.id ?? 'signed-out'}>{children}</AccountStore>
}

function AccountStore({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } }))
  return <QueryClientProvider client={queryClient}><AppStoreProvider>{children}<Toaster richColors position="bottom-right" /></AppStoreProvider></QueryClientProvider>
}
