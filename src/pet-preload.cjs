/**
 * Pet window preload — bridges the pet-view page to the main process.
 *
 * - setClickThrough(on): toggles window mouse-event pass-through for the
 *   transparent regions (the pet image itself stays interactive).
 * - dragStart/dragMove/dragEnd(): JS-driven dragging from the pet image only
 *   (the old whole-window -webkit-app-region drag made far-away empty space
 *   draggable). The main process positions the window relative to the live
 *   cursor, so renderer screenX deltas never accumulate DPI rounding error.
 *
 * Sandboxed preloads may require('electron') for contextBridge/ipcRenderer.
 */

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('petBridge', {
  viewReady: () => ipcRenderer.send('pet-view-ready'),
  setClickThrough: (on) => ipcRenderer.send('set-click-through', Boolean(on)),
  onClickThroughChanged: (callback) => {
    const listener = (_event, on) => callback(Boolean(on))
    ipcRenderer.on('click-through-changed', listener)
    return () => ipcRenderer.removeListener('click-through-changed', listener)
  },
  setForceInteractive: (on) => ipcRenderer.send('force-interactive', Boolean(on)),
  setHitRects: (rects) => ipcRenderer.send('hit-rects', rects),
  dragStart: (clientX, clientY) => ipcRenderer.send('drag-start', Number(clientX) || 0, Number(clientY) || 0),
  dragMove: () => ipcRenderer.send('drag-move'),
  dragEnd: () => ipcRenderer.send('drag-end'),
  getPosition: () => ipcRenderer.invoke('get-position'),
  // 本窗建窗时采用的宿主坐标。
  getInitialPosition: () => ipcRenderer.invoke('get-initial-position'),
  // 同步宿主最新坐标。null 表示默认落点，只移动，不再回写配置。
  syncPosition: (pos) => pos === null || (Number.isFinite(pos?.x) && Number.isFinite(pos?.y))
    ? ipcRenderer.invoke('sync-position', pos && { x: Math.round(pos.x), y: Math.round(pos.y) })
    : Promise.resolve(null),
  // 右键菜单「重置位置」：清宿主持久化坐标并把窗口搬回默认落点，resolve {x,y}
  resetPosition: () => ipcRenderer.invoke('reset-position'),
  // 右键菜单：工作区坐标 + 按包围盒扩窗，invoke 返回 {width,height,dx,dy}
  getWorkArea: () => ipcRenderer.invoke('get-work-area'),
  menuExpand: (left, top, right, bottom) => ipcRenderer.invoke(
    'menu-expand',
    Number(left) || 0,
    Number(top) || 0,
    Number(right) || 0,
    Number(bottom) || 0,
  ),
  menuRestore: () => ipcRenderer.invoke('menu-restore'),
  // 无网页在线时点击卡片：请主进程用系统浏览器打开 DSH 网页端（URL 由主进程决定）
  openDshPage: () => ipcRenderer.invoke('open-dsh-page'),
  openPendingSession: (sessionId) => ipcRenderer.invoke('open-pending-session', sessionId),
  // 绘画作品：独立窗口显示在桌面右上角（不遮气泡）
  artworkOpen: (w, h) => ipcRenderer.send('artwork-open', Number(w) || 240, Number(h) || 240),
  artworkSet: (dataUrl) => ipcRenderer.send('artwork-set', String(dataUrl)),
  artworkClear: () => ipcRenderer.send('artwork-clear'),
  artworkFade: () => ipcRenderer.send('artwork-fade'),
  artworkClose: () => ipcRenderer.send('artwork-close'),
})
