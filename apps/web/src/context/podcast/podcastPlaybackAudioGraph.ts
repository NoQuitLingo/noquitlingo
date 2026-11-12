type PlaybackGraph = {
  context: AudioContext;
  source: MediaElementAudioSourceNode;
};
const graphs = new WeakMap<HTMLAudioElement, PlaybackGraph>();

export function hasPodcastPlaybackAudioGraph(audio: HTMLAudioElement) {
  return graphs.has(audio);
}

/** An element can enter Web Audio only once; all capture consumers share it. */
export function getPodcastPlaybackAudioGraph(
  audio: HTMLAudioElement,
  AudioCtx: new () => AudioContext = AudioContext,
): PlaybackGraph {
  let graph = graphs.get(audio);
  if (!graph) {
    const context = new AudioCtx();
    const source = context.createMediaElementSource(audio);
    source.connect(context.destination);
    graph = { context, source };
    graphs.set(audio, graph);
  }
  return graph;
}

/** Call only when the element itself is retired, never merely when CC closes. */
export function disposePodcastPlaybackAudioGraph(audio: HTMLAudioElement) {
  const graph = graphs.get(audio);
  if (!graph) return;
  graph.source.disconnect();
  void graph.context.close().catch(() => undefined);
  graphs.delete(audio);
}
