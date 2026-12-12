const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("subq", {
  pickFolder: () => ipcRenderer.invoke("subq:pick-folder"),
  setTheme: (theme) => ipcRenderer.invoke("subq:theme", theme),
  updates: {
    getState: () => ipcRenderer.invoke("subq:update-state"),
    check: () => ipcRenderer.invoke("subq:update-check"),
    download: () => ipcRenderer.invoke("subq:update-download"),
    install: () => ipcRenderer.invoke("subq:update-install"),
    onState: (handler) => {
      const listener = (_event, state) => handler(state);
      ipcRenderer.on("subq:update-state", listener);
      return () => ipcRenderer.removeListener("subq:update-state", listener);
    },
  },
});
