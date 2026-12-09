// Athena HPC see and steer (F20): what main and the renderer both name. No runtime imports, so the renderer and the
// sandboxed preload can use these.

/**
 * The feature row that gates everything F20 adds: the HPC item in the status bar, the HPC page, and later the
 * `athena:hpc:view:*` channels. With it off the Desktop is as F19 left it.
 */
export const HPC_VIEW_FEATURE = 'F20'

/** The id of the HPC item in the status bar (a contribution to `statusBar.right`). */
export const HPC_STATUS_ITEM_ID = 'athena-hpc'

/** The item's entry in the feature registry (row F20). */
export const HPC_STATUS_ITEM_ENTRY = `statusbar:${HPC_STATUS_ITEM_ID}`

/** The path of the HPC page (a contribution to `routes`, slice 05). */
export const HPC_PAGE_ROUTE = '/hpc'

/** The page's entry in the feature registry (row F20): in-app links and OS deep links to it are judged by it. */
export const HPC_PAGE_ENTRY = `route:${HPC_PAGE_ROUTE}`
