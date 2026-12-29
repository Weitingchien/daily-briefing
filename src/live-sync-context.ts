import { createContext } from 'react'

export interface LiveSyncRevisions {
  briefingRefresh: number
  runsRefresh: number
  wakeRefresh: number
}

export const LiveSyncContext = createContext<LiveSyncRevisions>({
  briefingRefresh: 0,
  runsRefresh: 0,
  wakeRefresh: 0,
})
