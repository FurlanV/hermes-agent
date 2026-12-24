import { createContext, useContext } from 'react'

/** F24: true inside the three sections, so that a row and its menu know it wherever Hermes draws them. */
export const PanelContext = createContext(false)

export const useInPanel = (): boolean => useContext(PanelContext)
