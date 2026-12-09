// Real-microphone CI only: records what the production page asks getUserMedia for, and the tracks it gets, without
// changing either, so the probe can check the constraints and simulate a device loss on a real track.
const { contextBridge } = require("electron");
contextBridge.executeInMainWorld({
  func: () => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.ciTracks = [];
    window.ciConstraints = [];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.ciConstraints.push(JSON.parse(JSON.stringify(constraints)));
      const stream = await open(constraints);
      window.ciTracks.push(...stream.getAudioTracks());
      return stream;
    };
  },
});
