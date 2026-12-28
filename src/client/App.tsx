import React, { Suspense, lazy } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { ToastProvider } from './components/common/Toast'
import { DialogProvider } from './context/DialogContext'
import { DataProvider } from './context/DataContext'
import { AppLayout } from './components/layout/AppLayout'
import { getEntrancePrefix } from './services/api'

const LoginPage = lazy(() => import('./pages/Login').then(m => ({ default: m.LoginPage })))
const ProfilesPage = lazy(() => import('./pages/Profiles').then(m => ({ default: m.ProfilesPage })))
const ProvidersPage = lazy(() => import('./pages/Providers').then(m => ({ default: m.ProvidersPage })))
const BaseYamlPage = lazy(() => import('./pages/BaseYaml').then(m => ({ default: m.BaseYamlPage })))
const LogsPage = lazy(() => import('./pages/Logs').then(m => ({ default: m.LogsPage })))

const PageFallback: React.FC = () => (
  <div className="flex items-center justify-center py-24 text-sm text-muted-foreground">
    加载中...
  </div>
)

export const App: React.FC = () => {
  return (
    <ToastProvider>
      <DialogProvider>
        <BrowserRouter basename={getEntrancePrefix()}>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />

              <Route
                element={
                  <DataProvider>
                    <AppLayout />
                  </DataProvider>
                }
              >
                <Route index element={<Navigate to="/profiles" replace />} />
                <Route path="/profiles" element={<ProfilesPage />} />
                <Route path="/providers" element={<ProvidersPage />} />
                <Route path="/base-yaml" element={<BaseYamlPage />} />
                <Route path="/logs" element={<LogsPage />} />
              </Route>

              <Route path="*" element={<Navigate to="/profiles" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </DialogProvider>
    </ToastProvider>
  )
}
