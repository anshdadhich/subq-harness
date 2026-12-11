const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("subq", {
  pickFolder: () => ipcRenderer.invoke("subq:pick-folder"),
});
