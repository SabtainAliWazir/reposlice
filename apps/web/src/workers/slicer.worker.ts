import {
  prepareRepoIndex,
  slicePreparedRepo,
  type PreparedRepoIndex,
  type SliceOptions,
  type SliceResult,
  type VirtualFile,
} from '@reposlice/core';

export type SlicerWorkerRequest =
  | {
      type: 'INDEX_AND_SLICE';
      requestId: number;
      repoKey: string;
      files: VirtualFile[];
      options: SliceOptions;
    }
  | {
      type: 'SLICE_CACHED';
      requestId: number;
      repoKey: string;
      options: SliceOptions;
    };

export type SlicerWorkerResponse =
  | {
      type: 'RESULT';
      requestId: number;
      result: SliceResult;
      codeFiles: string[];
      durationMs: number;
      cacheHit: boolean;
    }
  | {
      type: 'CACHE_MISS';
      requestId: number;
    }
  | {
      type: 'ERROR';
      requestId: number;
      message: string;
    };

let cachedIndex: PreparedRepoIndex | null = null;
let cachedRepoKey: string | null = null;
let cachedRedact: boolean | null = null;

self.onmessage = (event: MessageEvent<SlicerWorkerRequest>) => {
  const msg = event.data;

  try {
    const wantRedact = msg.options.redactSecrets ?? true;

    if (msg.type === 'SLICE_CACHED') {
      if (
        !cachedIndex ||
        cachedRepoKey !== msg.repoKey ||
        cachedRedact !== wantRedact
      ) {
        const miss: SlicerWorkerResponse = {
          type: 'CACHE_MISS',
          requestId: msg.requestId,
        };
        self.postMessage(miss);
        return;
      }

      const start = performance.now();
      const result = slicePreparedRepo(cachedIndex, msg.options);
      const durationMs = Math.round((performance.now() - start) * 10) / 10;

      const resp: SlicerWorkerResponse = {
        type: 'RESULT',
        requestId: msg.requestId,
        result,
        codeFiles: cachedIndex.codeFiles,
        durationMs,
        cacheHit: true,
      };
      self.postMessage(resp);
      return;
    }

    if (msg.type === 'INDEX_AND_SLICE') {
      const start = performance.now();
      const canReuse =
        cachedIndex !== null &&
        cachedRepoKey === msg.repoKey &&
        cachedRedact === wantRedact;

      if (!canReuse) {
        cachedIndex = prepareRepoIndex(msg.files, {
          redactSecrets: wantRedact,
          customIgnore: msg.options.customIgnore,
        });
        cachedRepoKey = msg.repoKey;
        cachedRedact = wantRedact;
      }

      const result = slicePreparedRepo(cachedIndex!, msg.options);
      const durationMs = Math.round((performance.now() - start) * 10) / 10;

      const resp: SlicerWorkerResponse = {
        type: 'RESULT',
        requestId: msg.requestId,
        result,
        codeFiles: cachedIndex!.codeFiles,
        durationMs,
        cacheHit: canReuse,
      };
      self.postMessage(resp);
    }
  } catch (err) {
    const errResp: SlicerWorkerResponse = {
      type: 'ERROR',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(errResp);
  }
};
