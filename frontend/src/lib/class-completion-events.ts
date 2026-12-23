const channelName = "thinkova-class-completion";

export function announceClassCompletion() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName);
  channel.postMessage("completed");
  channel.close();
}

export function onClassCompletion(refresh: () => void) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = ({ data }) => {
    if (data === "completed") refresh();
  };
  return () => channel.close();
}
