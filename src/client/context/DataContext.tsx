import React, { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { AppData, Profile, Provider, SystemSettings } from '../types'
import { apiRequest } from '../services/api'
import { useToast } from '../components/common/Toast'

interface DataContextType {
  data: AppData | null
  loading: boolean
  activeProfileId: string
  setActiveProfileId: (id: string) => void
  refreshData: () => Promise<void>
  setProfiles: (profiles: Profile[]) => void
  setProvidersPool: (providers: Provider[]) => void
  setGlobalBaseYaml: (yaml: string) => void
  setSettings: (settings: SystemSettings) => void
}

const DataContext = createContext<DataContextType | null>(null)

export const DataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [data, setData] = useState<AppData | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeProfileId, setActiveProfileId] = useState<string>('')
  const { error } = useToast()

  const refreshData = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiRequest<AppData>('/api/config/data')
      if (res.success && res.data) {
        setData(res.data)
        setActiveProfileId(prev => {
          if (prev && res.data!.profiles.some(p => p.id === prev)) return prev
          return res.data!.profiles[0]?.id || ''
        })
      } else {
        error(res.error || '加载配置数据失败')
      }
    } finally {
      setLoading(false)
    }
  }, [error])

  useEffect(() => {
    refreshData()
  }, [refreshData])

  const setProfiles = useCallback((profiles: Profile[]) => {
    setData(prev => (prev ? { ...prev, profiles } : null))
  }, [])

  const setProvidersPool = useCallback((providersPool: Provider[]) => {
    setData(prev => (prev ? { ...prev, providersPool } : null))
  }, [])

  const setGlobalBaseYaml = useCallback((globalBaseYaml: string) => {
    setData(prev => (prev ? { ...prev, globalBaseYaml } : null))
  }, [])

  const setSettings = useCallback((settings: SystemSettings) => {
    setData(prev => (prev ? { ...prev, settings } : null))
  }, [])

  return (
    <DataContext.Provider
      value={{
        data,
        loading,
        activeProfileId,
        setActiveProfileId,
        refreshData,
        setProfiles,
        setProvidersPool,
        setGlobalBaseYaml,
        setSettings
      }}
    >
      {children}
    </DataContext.Provider>
  )
}

export function useAppData(): DataContextType {
  const context = useContext(DataContext)
  if (!context) {
    throw new Error('useAppData must be used within DataProvider')
  }
  return context
}
