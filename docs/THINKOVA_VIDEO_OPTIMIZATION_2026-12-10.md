# ThinkOva video pipeline optimization

**Engineering work report, 10 December 2026**

ThinkOva now handles tutor replay uploads in three stages under one UUID. Browser uploads resume in chunks, FFmpeg compression runs in the background, and a separate worker verifies and publishes the MP4 from private Azure storage. One recording can compress while another uploads to Azure.

## Measured storage savings

| Test input | Original → stored | Storage saved |
| --- | --- | ---: |
| 1 GiB tutor dashboard exercise | 1,024 MiB → approximately 175 MiB | **82.92%** |
| 720p synthetic recording | 9,430,207 B → 2,164,350 B | **77.05%** |
| Small synthetic recording | 249,906 B → 78,825 B | **68.46%** |
| Previously compressed sample | 78,825 B → 73,855 B | **6.31%** |

Savings = (original bytes − stored bytes) ÷ original bytes × 100. The 1 GiB result is from the earlier full dashboard exercise. The smaller files are from the live Azure regression run after the worker split. These figures measure final MP4 storage for the tested inputs. Encode speed, ffprobe latency, CDN performance, and batch throughput were unmeasured. [Azure regression test](../tests/recording-review-azure.test.ts)

## FFmpeg and ffprobe

- **FFmpeg compression.** The worker uses H.264 with CRF 24, the veryfast preset and yuv420p output. It checks roughly 60-second segments and saves their checksums for recovery. Final assembly encodes a continuous AAC track where audio is present, moves MP4 metadata to the front for playback and runs a decode check. A smaller source MP4 can be kept when it passes format checks, with lossless fast-start remux available where appropriate.
- **ffprobe validation and metadata.** The backend checks duration, streams, resolution, codecs, audio and embedded chapters. The playback API serves saved metadata to the lesson player’s “What you get from the video” panel. The browser can supply duration and resolution for older recordings. [Recording worker](../backend/recordings/source-worker.ts) · [Media inspection](../backend/recordings/probe.ts)

<!-- page-break -->

## Upload and publication workflow

| Stage | What changed |
| --- | --- |
| Tutor → ThinkOva | Reserve the UUID before transfer. Accept up to 1 GiB using two concurrent 8 MiB chunks. Check chunk size and SHA-256, skip verified chunks on retry, then queue work so the tutor can close the dashboard. |
| FFmpeg worker | Show encode progress, checkpoint validated segments, and resume from the first unfinished segment. Compression and publication each have their own lease and retries. The 25-minute FFmpeg limit applies per invocation. |
| Azure → publication | Reconcile fixed 2 MiB blocks and send missing blocks under the same UUID. Verify size, type and ETag, then publish to the course and applicable batch without an approval step. |

MongoDB stores the tutor, class scope, metadata and UUID playback path. Eligible students see the replay. The admin recordings page polls for publication entries and links to the same authenticated playback route. Staging cleanup handles expired tickets, abandoned jobs and leftover files. Legacy uploads still use the synchronous path. [Integration guide](../docs/LOCAL_BACKEND_INTEGRATION.md)

## Protected CDN playback

ThinkOva checks the viewer’s access on the UUID route and redirects to an HTTPS read-only SAS. Playback defaults to a 15-minute SAS and goes to the configured CDN when one is set, or directly to Blob Storage otherwise. Upload credentials are separate. For resumable Azure block writes, the backend uses a 30-minute read/write SAS.

Fast-start MP4 and HTTP byte ranges support playback and seeking without downloading the entire file first. The player can refresh an expired playback link and restore position. Protected content uses private, no-store responses. Live Azure byte ranges passed. CDN edge latency, cache savings and deployed-edge behavior remain unverified. [CDN implementation](../backend/lib/video-cdn.ts) · [Endpoint validation script](../scripts/validate-cdn-playback.mjs)

## Verification

Type checking and 35 scoped tests passed in the worker-split verification. The live Azure run interrupted compression, reused a validated segment, published under the same UUID, and checked enrolled-student playback and access denial outside the matching course or batch. It also exercised a dropped Azure block response. A new 1 GiB benchmark is needed to quantify any throughput gain from overlapping worker stages.
