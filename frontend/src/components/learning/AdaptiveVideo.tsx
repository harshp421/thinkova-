"use client";
import { useEffect, useRef, type ComponentPropsWithRef, type RefObject } from "react";
import type Hls from "hls.js";

type Props = Omit<ComponentPropsWithRef<"video">, "src" | "ref"> & {
  src: string;
  adaptive?: boolean;
  ref?: RefObject<HTMLVideoElement | null>;
};

export function AdaptiveVideo({ src, adaptive, ref, ...props }: Props) {
  const local = useRef<HTMLVideoElement>(null);
  const target = ref || local;
  useEffect(() => {
    const video = target.current;
    if (!video) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let player: Hls | undefined;
    let fallback = false;
    let lastPosition = 0;
    let playing = false;
    let renewedAt = Date.now();
    let adaptiveLoadedAt = renewedAt;
    let renewingAdaptive = false;
    function direct() {
      if (signal.aborted || fallback || !video) return;
      fallback = true;
      const position = lastPosition;
      const resume = playing;
      player?.destroy();
      player = undefined;
      if (position || resume)
        video.addEventListener(
          "loadedmetadata",
          () => {
            video.currentTime = position;
            if (resume) void video.play().catch(() => { });
          },
          { once: true, signal },
        );
      video.src = src;
    }
    const protectedSource = src.startsWith("/api/learning/videos/blob/");
    video.addEventListener(
      "timeupdate",
      () => {
        if (video.currentTime) lastPosition = video.currentTime;
      },
      { signal },
    );
    video.addEventListener(
      "playing",
      () => {
        playing = true;
      },
      { signal },
    );
    video.addEventListener(
      "pause",
      () => {
        if (!video.error) playing = false;
      },
      { signal },
    );
    video.addEventListener(
      "error",
      () => {
        if (!protectedSource) return;
        if (!fallback) {
          direct();
          return;
        }
        if (Date.now() - renewedAt < 27 * 60000) return;
        renewedAt = Date.now();
        fallback = false;
        direct();
      },
      { signal },
    );
    async function start() {
      if (!video || !protectedSource || adaptive === false) return direct();
      const url = new URL(src, location.origin);
      if (adaptive === undefined) {
        url.searchParams.set("stream", "info");
        const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]), cache: "no-store" });
        if (!response.ok || !(await response.json()).adaptive) return direct();
      }
      if (signal.aborted) return;
      url.searchParams.set("stream", "master");
      adaptiveLoadedAt = Date.now();
      if (!window.MediaSource && video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = url.href;
        return;
      }
      const { default: Hls } = await import("hls.js");
      if (signal.aborted) return;
      if (!Hls.isSupported()) return direct();
      player = new Hls({
        startLevel: 0,
        abrEwmaDefaultEstimate: 350000,
        capLevelToPlayerSize: true,
        maxBufferLength: 24,
        backBufferLength: 30,
      });
      player.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal || signal.aborted) return;
        if (!renewingAdaptive && Date.now() - adaptiveLoadedAt >= 4 * 60_000) {
          renewingAdaptive = true;
          const position = lastPosition;
          const resume = playing;
          player?.destroy();
          player = undefined;
          video.addEventListener("loadedmetadata", () => {
            video.currentTime = position;
            if (resume) void video.play().catch(() => { });
          }, { once: true, signal });
          void start().catch(direct).finally(() => { renewingAdaptive = false; });
        } else direct();
      });
      player.loadSource(url.href);
      player.attachMedia(video);
    }
    void start().catch(direct);
    return () => {
      controller.abort();
      player?.destroy();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [src, adaptive, target]);
  return <video {...props} ref={target} />;
}
