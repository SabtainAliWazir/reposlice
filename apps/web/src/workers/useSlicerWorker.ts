import { useEffect, useRef, useState } from 'react';
import type { SliceOptions, SliceResult, VirtualFile } from '@reposlice/core/meta';
import type { SlicerWorkerRequest, SlicerWorkerResponse } from './slicer.worker';

export interface UseSlicerWorkerState {
  result: SliceResult | null;
  codeFiles: string[];
  isSlicing: boolean;
  durationMs: number | null;
  cacheHit: boolean;
  workerError: string;
}

export function useSlicerWorker(
  repoKey: string,
  files: VirtualFile[],
  options: SliceOptions,
): UseSlicerWorkerState {
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef<number>(0);
  const lastIndexedKeyRef = useRef<string>('');
  const lastRedactRef = useRef<boolean | null>(null);
  const latestFilesRef = useRef<VirtualFile[]>(files);
  const latestOptionsRef = useRef<SliceOptions>(options);
  const latestRepoKeyRef = useRef<string>(repoKey);

  latestFilesRef.current = files;
  latestOptionsRef.current = options;
  latestRepoKeyRef.current = repoKey;

  const [state, setState] = useState<UseSlicerWorkerState>({
    result: null,
    codeFiles: [],
    isSlicing: true,
    durationMs: null,
    cacheHit: false,
    workerError: '',
  });

  // Lazily spawn the worker once on mount
  useEffect(() => {
    const worker = new Worker(
      new URL('./slicer.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<SlicerWorkerResponse>) => {
      const msg = event.data;

      if (msg.type === 'CACHE_MISS') {
        if (msg.requestId !== requestIdRef.current) return;
        const req: SlicerWorkerRequest = {
          type: 'INDEX_AND_SLICE',
          requestId: msg.requestId,
          repoKey: latestRepoKeyRef.current,
          files: latestFilesRef.current,
          options: latestOptionsRef.current,
        };
        worker.postMessage(req);
        return;
      }

      // Discard stale out-of-order results
      if (msg.requestId !== requestIdRef.current) return;

      if (msg.type === 'ERROR') {
        setState((prev) => ({
          ...prev,
          isSlicing: false,
          workerError: msg.message,
        }));
        return;
      }

      if (msg.type === 'RESULT') {
        setState({
          result: msg.result,
          codeFiles: msg.codeFiles,
          isSlicing: false,
          durationMs: msg.durationMs,
          cacheHit: msg.cacheHit,
          workerError: '',
        });
      }
    };

    worker.onerror = (err) => {
      setState((prev) => ({
        ...prev,
        isSlicing: false,
        workerError: err.message || 'Slicer worker crashed.',
      }));
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  // Trigger indexing or cached slicing whenever repo or options change
  const entriesKey = JSON.stringify(options.entries ?? []);
  const customIgnoreKey = JSON.stringify(options.customIgnore ?? []);
  const redactFlag = options.redactSecrets ?? true;

  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) return;

    const needsIndex =
      lastIndexedKeyRef.current !== repoKey || lastRedactRef.current !== redactFlag;

    const reqId = ++requestIdRef.current;
    setState((prev) => ({ ...prev, isSlicing: true, workerError: '' }));

    const dispatch = () => {
      if (needsIndex) {
        lastIndexedKeyRef.current = repoKey;
        lastRedactRef.current = redactFlag;
        const req: SlicerWorkerRequest = {
          type: 'INDEX_AND_SLICE',
          requestId: reqId,
          repoKey,
          files,
          options,
        };
        worker.postMessage(req);
      } else {
        const req: SlicerWorkerRequest = {
          type: 'SLICE_CACHED',
          requestId: reqId,
          repoKey,
          options,
        };
        worker.postMessage(req);
      }
    };

    // Immediate for repo changes, short 40ms debounce for rapid slider drags
    if (needsIndex) {
      dispatch();
      return undefined;
    }
    const timer = window.setTimeout(dispatch, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    repoKey,
    files,
    entriesKey,
    options.depth,
    options.budget,
    options.smartBarrels,
    redactFlag,
    options.format,
    customIgnoreKey,
  ]);

  return state;
}
