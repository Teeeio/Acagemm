"""MCPTI kernel-duration sums. Import is inert; no build, Torch import or fallback."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import threading

MEASUREMENT = {
    "schemaVersion": "operator-studio.benchmark-measurement/v1",
    "timeScope": "kernel-duration-sum-per-invocation",
    "statistic": "arithmetic-mean", "unit": "us", "backend": "mcpti",
}
_SDK_FILES = {
    "/opt/maca-3.7.1/lib/libmcpti.so": "c365a91c769390b32924496dacc548b6736041a99bf40e7e32f58d312e984c44",
    "/opt/maca-3.7.1/include/mcpti/mcpti.h": "8d280365099be08c332c2960fb7ef71314274746acfad799c001b94229fc8b1b",
    "/opt/maca-3.7.1/include/mcpti/mcpti_type.h": "a9be1b75203e1cee64b2f453fcb6e2f5496fb188116f0d55e510e86ab7e32f69",
    "/opt/maca-3.7.1/include/mcr/mcpti_runtime_cbid.h": "203e856893e5ad305ff4b8e9100e4e6dd427f28b03ccdf01931473db9c0eb5a9",
}
_COLLECTOR = None


class NativeActivityError(RuntimeError):
    def __init__(self, code, details):
        super().__init__(f"{code}: {details}")
        self.code = code
        self.details = details


def _file_identity(path):
    data = path.read_bytes()
    return {"path": str(path), "sha256": "sha256:" + hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def probe_identity():
    """After Torch runtime initialization: read identity and version, enable no activity."""
    here = Path(__file__).resolve().parent
    try:
        files = [_file_identity(here / name) for name in
                 ("libacagemm_mcpti.so", "native_activity.cpp", "native_activity.py")]
        sdk = []
        for name, expected in _SDK_FILES.items():
            item = _file_identity(Path(name))
            if item["sha256"] != "sha256:" + expected:
                raise NativeActivityError("MCPTI_SDK_IDENTITY_MISMATCH", {"file": item, "expected": expected})
            sdk.append(item)
        lib = ctypes.CDLL(str(here / "libacagemm_mcpti.so"))
        lib.acp_version.argtypes = [ctypes.POINTER(ctypes.c_uint32)]
        lib.acp_version.restype = ctypes.c_int
        version = ctypes.c_uint32()
        rc = lib.acp_version(ctypes.byref(version))
        if rc or version.value != 18:
            raise NativeActivityError("MCPTI_VERSION_UNQUALIFIED", {"returnCode": rc, "version": version.value})
    except (OSError, AttributeError) as error:
        raise NativeActivityError("MCPTI_IDENTITY_UNAVAILABLE", {"message": str(error)}) from error
    return {"kind": "maca-mcpti-kernel-mean-v1", "reportedUnit": "us", "repeatsUnit": "count",
            "warmupUnit": "count", "statistic": "arithmetic-mean",
            "timeScope": "kernel-duration-sum-per-invocation", "validated": True,
            "validationScope": "identity-and-version-admission-only", "mcptiVersion": version.value,
            "nativeFiles": files, "sdkFiles": sdk}


class _Collector:
    def __init__(self):
        self.active = None
        self.poisoned = None
        self.lib = ctypes.CDLL(str(Path(__file__).with_name("libacagemm_mcpti.so")))
        for name in ("acp_init", "acp_push", "acp_pop", "acp_flush"):
            getattr(self.lib, name).restype = ctypes.c_int
        self.lib.acp_init.argtypes = []
        self.lib.acp_push.argtypes = [ctypes.c_uint64]
        self.lib.acp_pop.argtypes = [ctypes.c_uint64]
        self.lib.acp_flush.argtypes = [ctypes.c_char_p]
        self.lib.acp_timestamp.argtypes = []
        self.lib.acp_timestamp.restype = ctypes.c_uint64
        self.next_id = 0
        self.batch_index = 0
        self.active = None
        self.poisoned = None
        self.check(self.lib.acp_init(), "initialize")

    def check(self, code, operation):
        if code:
            self.poisoned = {"operation": operation, "returnCode": code}
            raise NativeActivityError("MCPTI_NATIVE_CALL_FAILED", self.poisoned)

    def timestamp(self):
        value = self.lib.acp_timestamp()
        if not value:
            self.check(-1, "timestamp")
        return value

    def flush(self, path):
        self.check(self.lib.acp_flush(os.fsencode(path)), "flush")
        try:
            return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        except (OSError, ValueError) as error:
            self.poisoned = {"path": str(path), "message": str(error)}
            raise NativeActivityError("MCPTI_RAW_UNREADABLE", self.poisoned) from error


def _intervals(records):
    intervals = sorted((int(r['startNs']), int(r['endNs'])) for r in records)
    total = sum(end-start for start, end in intervals)
    union, right = 0, None
    for start, end in intervals:
        union += max(0, end-max(start, right)) if right is not None else end-start
        right = max(right, end) if right is not None else end
    return {'recordCount': len(records), 'sumDurationNs': str(total),
            'firstLastSpanNs': str(max(e for _, e in intervals)-intervals[0][0]) if intervals else '0',
            'unionDurationNs': str(union), 'overlapDurationNs': str(total-union)}


def _analyze(records, ids, begin_ns, end_ns, raw_path, call_sites, warmup, repeats):
    """Exact external/API/device joins; sums are cumulative work, never E2E latency."""
    result = {'schemaVersion': 'operator-studio.mcpti-batch/v1', 'scope': 'kernel-duration-sum-per-invocation', 'status': 'unknown',
        'rawPath': str(raw_path), 'rawSha256': hashlib.sha256(raw_path.read_bytes()).hexdigest(),
        'batchStartNs': str(begin_ns), 'batchEndNs': str(end_ns), 'callIds': [str(x) for x in ids],
        'callSites': call_sites, 'warmup': warmup, 'repeats': repeats,
        'binding': 'CUSTOM0 externalId -> observed API kind/correlationId -> native device activity correlation fields',
        'interpretation': 'Kernel sum is cumulative kernel execution, not end-to-end latency. Host/API/copy/memset are separate; no subtraction or additive E2E estimate.',
        'statistic': 'arithmetic-mean',
        'ordinaryLaunchPolicy': {'runtimeApiKind': 5, 'allowedCbids': {'56': 'mcLaunchKernel', '60': 'mcModuleLaunchKernel'},
            'forbiddenGraphLaunchCbid': 333, 'installedCbidHeaderSha256': '203e856893e5ad305ff4b8e9100e4e6dd427f28b03ccdf01931473db9c0eb5a9'},
        'warnings': [], 'reasons': []}
    reasons = result['reasons']
    headers = [r for r in records if r['type'] == 'header']
    footers = [r for r in records if r['type'] == 'footer']
    if len(headers) != 1 or len(footers) != 1:
        reasons.append('missing_or_duplicate_envelope')
        return result
    h, f = headers[0], footers[0]
    result['collection'] = {**h, **f}
    if h.get('mcptiVersion') != 18 or h.get('schemaVersion') != 'acagemm.mcpti-raw/v2' or h.get('customKind') != 3:
        reasons.append('native_version_or_record_schema_not_pinned')
    if type(h.get('flushFlags')) is not int or h['flushFlags'] != 0 or h.get('flushPolicy') != 'complete-records-only/v1':
        reasons.append('native_flush_policy_not_complete_records_only')
    if f.get('otherRecordCount', 0) or f.get('recordCount') != sum(r['type'] in ('api', 'external', 'kernel', 'memcpy', 'memset') for r in records):
        reasons.append('unparsed_or_inconsistent_record_count')
    graph_launch_seen = any(r['type'] == 'api' and r['kind'] == 5 and r['cbid'] == 333 for r in records)
    if graph_launch_seen:
        reasons.append('graph_launch_API_observed')
    metadata_warning_count = 0
    memset_metadata_warning_count = 0
    if h['flushResult'] or f['decodeError'] or f['dropQueryError'] or f['dropped'] or f['overflow']:
        reasons.append('native_collection_incomplete')
    sites = {int(s['externalId']): s for s in call_sites}
    if len(ids) != warmup + repeats or len(set(ids)) != warmup + repeats or len(call_sites) != warmup + repeats or set(sites) != set(ids) or not 0 < begin_ns < end_ns:
        reasons.append('invalid_call_count_sites_or_clock')
        return result
    grouped = {identity: {'externalId': str(identity), 'kernels': [], 'memcpy': [], 'memset': [], 'apis': []} for identity in ids}
    associations = {}
    for r in records:
        if r['type'] == 'external' and r['externalKind'] == h['customKind']:
            associations.setdefault(r['correlationId'], set()).add(int(r['externalId']))
    api_by_key = {}
    unscoped_api_count = 0
    for r in records:
        if r['type'] != 'api':
            continue
        api_by_key.setdefault((r['kind'], r['correlationId']), []).append(r)
        linked = associations.get(r['correlationId'], set())
        if not linked:
            unscoped_api_count += 1  # Event/sync API outside run(); retained in original raw file.
            continue
        if len(linked) != 1 or next(iter(linked)) not in grouped:
            reasons.append('ambiguous_or_foreign_API_external_correlation')
            continue
        identity = next(iter(linked))
        site = sites[identity]
        if (r['processId'], r['threadId']) != (site['processId'], site['threadId']):
            reasons.append('API_thread_or_process_differs_from_external_call')
        if not begin_ns <= int(r['startNs']) <= int(r['endNs']) <= end_ns or not int(r['startNs']):
            reasons.append('API_timestamp_missing_or_outside_native_batch')
        grouped[identity]['apis'].append(r)
    api_correlations = {key[1] for key in api_by_key}
    if any(correlation not in api_correlations for correlation, linked in associations.items() if linked):
        reasons.append('external_correlation_has_no_API_record')
    result['unscopedApiRecordCount'] = unscoped_api_count
    device_records = [r for r in records if r['type'] in ('kernel', 'memcpy', 'memset')]
    result['activityRecordCounts'] = {kind: sum(r['type'] == kind for r in device_records) for kind in ('kernel', 'memcpy', 'memset')}
    seen = set()
    for r in device_records:
        runtime_memset = api_by_key.get((5, r['correlationId']), []) if r['type'] == 'memset' else []
        # Installed Memset4 says driver correlation, while ActivityAPI documents
        # both domains. This exact runtime mcMemset route is observed in the
        # retained C500 trace; other runtime memset APIs remain unqualified.
        runtime_memset = (len(runtime_memset) == 1 and runtime_memset[0]['cbid'] == 146
                          and runtime_memset[0]['returnValue'] == 0)
        if r['type'] == 'memcpy':
            routes = [(4, r['correlationId'], 'driver'), (5, r['runtimeCorrelationId'], 'runtime')]
        elif r['type'] == 'memset':
            routes = [(4, r['correlationId'], 'driver')]
            if runtime_memset:
                routes.append((5, r['correlationId'], 'runtime'))
        else:
            routes = [(4, r['correlationId'], 'driver'), (5, r['correlationId'], 'runtime')]
        owners, evidence = set(), []
        for kind, correlation, domain in routes:
            observed = api_by_key.get((kind, correlation), [])
            linked = associations.get(correlation, set())
            if len(observed) > 1 and linked:
                reasons.append('ambiguous_device_API_route')
            if observed and linked:
                owners.update(linked)
                evidence.append({'apiKind': kind, 'domain': domain, 'correlationId': correlation, 'matchingApiRecords': len(observed)})
        if len(owners) != 1 or next(iter(owners), None) not in grouped:
            reasons.append('missing_ambiguous_or_foreign_device_activity_binding')
            continue
        identity = next(iter(owners))
        start, end = int(r['startNs']), int(r['endNs'])
        if not start or not end:
            reasons.append('device_timestamp_missing')
        if end <= start:
            reasons.append('device_duration_nonpositive')
        if not (begin_ns <= start <= end_ns and begin_ns <= end <= end_ns):
            reasons.append('device_timestamp_outside_native_batch')
        if r['type'] == 'kernel':
            launch = api_by_key.get((5, r['correlationId']), [])
            ordinary = len(launch) == 1 and launch[0]['cbid'] in (56, 60) and launch[0]['returnValue'] == 0
            if not ordinary:
                reasons.append('kernel_not_bound_to_successful_pinned_ordinary_runtime_launch')
            node, graph = int(r.get('graphNodeId', -1)), r.get('graphId')
            if node != 0 or graph not in (0, 0xffffffff):
                reasons.append('graph_metadata_outside_bounded_ordinary_launch_policy')
            elif graph == 0xffffffff and ordinary and not graph_launch_seen:
                metadata_warning_count += 1
        elif (r['type'] == 'memset' and runtime_memset and not graph_launch_seen
              and int(r.get('graphNodeId', -1)) == 0 and r.get('graphId') in (0, 0xffffffff)):
            if r['graphId'] == 0xffffffff:
                memset_metadata_warning_count += 1
        elif r.get('graphId', 0) or int(r.get('graphNodeId', 0)):
            reasons.append('copy_or_memset_graph_metadata_not_qualified')
        fingerprint = (r['type'], r['correlationId'], r['deviceId'], r['contextId'], r['streamId'], start, end, r.get('gridId'))
        if fingerprint in seen:
            reasons.append('duplicate_device_activity_record')
        seen.add(fingerprint)
        key = 'kernels' if r['type'] == 'kernel' else r['type']
        grouped[identity][key].append({**r, 'bindingEvidence': evidence, 'durationNs': str(end-start)})
    if any(not call['kernels'] for call in grouped.values()):
        reasons.append('call_has_no_correlated_kernel')
    if len({(r['deviceId'], r['contextId']) for r in device_records}) != 1:
        reasons.append('multiple_or_absent_device_context')
    if metadata_warning_count:
        result['warnings'].append({'code': 'installed_vendor_graph_id_metadata_conflicts_with_header',
            'kernelRecordCount': metadata_warning_count, 'observedGraphId': 0xffffffff, 'observedGraphNodeId': '0',
            'interpretation': 'Retained only for exact successful ordinary runtime cbid 56/60 with no GraphLaunch 333. UINT32_MAX is an observed metadata anomaly, not a documented valid graph sentinel, graph support, or whole-record ABI conformance.'})
    if memset_metadata_warning_count:
        result['warnings'].append({'code': 'installed_runtime_memset_metadata_conflicts_with_header',
            'memsetRecordCount': memset_metadata_warning_count, 'runtimeCbid': 146,
            'observedGraphId': 0xffffffff, 'observedGraphNodeId': '0',
            'interpretation': 'Exact successful runtime mcMemset correlation is observed although Memset4 documents driver correlation. UINT32_MAX is retained as an observed metadata anomaly only; no GraphLaunch 333, other runtime memset API, or graph support is qualified.'})
    result['calls'] = [grouped[identity] for identity in ids]
    result['reasons'] = list(dict.fromkeys(reasons))
    if result['reasons']:
        return result
    for index, call in enumerate(result['calls']):
        call['phase'] = 'warmup' if index < warmup else 'measured'
        call['kernelTiming'] = _intervals(call['kernels'])
        call['memcpyTiming'] = {**_intervals(call['memcpy']), 'bytes': str(sum(int(r['bytes']) for r in call['memcpy']))}
        call['memsetTiming'] = {**_intervals(call['memset']), 'bytes': str(sum(int(r['bytes']) for r in call['memset']))}
        call['allDeviceActivityTiming'] = _intervals(call['kernels']+call['memcpy']+call['memset'])
        call['hostApiByKind'] = {str(kind): _intervals([r for r in call['apis'] if r['kind'] == kind]) for kind in (4, 5)}
    measured = result['calls'][warmup:]
    values = [int(c['kernelTiming']['sumDurationNs'])/1000 for c in measured]
    ordered = sorted(values)
    result.update(status='observed', kernelSumValuesUs=values,
        kernelSpanValuesUs=[int(c['kernelTiming']['firstLastSpanNs'])/1000 for c in measured],
        kernelOverlapValuesUs=[int(c['kernelTiming']['overlapDurationNs'])/1000 for c in measured],
        kernelSumSummary={'p50Us': ordered[int((repeats - 1) * .5)], 'p95Us': ordered[int((repeats - 1) * .95)], 'minUs': ordered[0], 'maxUs': ordered[-1], 'samples': repeats},
        kernelCountsPerCall=[len(c['kernels']) for c in result['calls']])
    return result


class NativeTimer:
    def __init__(self, directory):
        global _COLLECTOR
        self.identity = probe_identity()
        if _COLLECTOR is None:
            # Keep even a failed collector: never retry registration in this process.
            _COLLECTOR = _Collector.__new__(_Collector)
            try:
                _COLLECTOR.__init__()
            except (OSError, AttributeError) as error:
                _COLLECTOR.poisoned = {"message": str(error)}
                raise NativeActivityError("MCPTI_COLLECTOR_UNAVAILABLE", _COLLECTOR.poisoned) from error
        self.collector = _COLLECTOR
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.ids = []
        self.sites = []

    def _artifact(self, path):
        result = _file_identity(path)
        result["path"] = str(path.relative_to(self.directory.parent)).replace("\\", "/")
        return result

    def begin(self, warmup, repeats):
        if type(warmup) is not int or warmup < 0 or type(repeats) is not int or repeats < 1:
            raise NativeActivityError("MCPTI_SAMPLE_COUNTS_INVALID", {"warmup": warmup, "repeats": repeats})
        collector = self.collector
        if collector.poisoned or collector.active is not None:
            raise NativeActivityError("MCPTI_COLLECTOR_UNAVAILABLE", {"poisoned": collector.poisoned, "batchActive": collector.active is not None})
        self.warmup, self.repeats = warmup, repeats
        self.ids, self.sites = [], []
        collector.batch_index += 1
        label = f"{collector.batch_index:06d}"
        self.raw_path = self.directory / f"batch-{label}.jsonl"
        self.setup_path = self.directory / f"setup-{label}.jsonl"
        self.binding_path = self.directory / f"binding-{label}.jsonl"
        setup = collector.flush(self.setup_path)
        headers = [r for r in setup if r.get('type') == 'header']
        footers = [r for r in setup if r.get('type') == 'footer']
        valid = len(headers) == len(footers) == 1
        if valid:
            h, f = headers[0], footers[0]
            valid = (h.get('schemaVersion') == 'acagemm.mcpti-raw/v2' and h.get('mcptiVersion') == 18 and h.get('customKind') == 3
                and type(h.get('flushFlags')) is int and h['flushFlags'] == 0 and h.get('flushPolicy') == 'complete-records-only/v1'
                and h.get('flushResult') == 0 and all(f.get(k) == 0 for k in ('dropped', 'overflow', 'decodeError', 'dropQueryError', 'otherRecordCount'))
                and f.get('recordCount') == sum(r.get('type') in ('api', 'external', 'kernel', 'memcpy', 'memset') for r in setup)
                and not any(r.get('type') == 'api' and r.get('kind') == 5 and r.get('cbid') == 333 for r in setup))
        if not valid:
            collector.poisoned = {"setupArtifact": self._artifact(self.setup_path)}
            raise NativeActivityError("MCPTI_SETUP_INCOMPLETE", collector.poisoned)
        self.begin_ns = collector.timestamp()
        collector.active = self

    def invoke(self, function):
        collector = self.collector
        if collector.active is not self or collector.poisoned:
            raise NativeActivityError("MCPTI_BATCH_NOT_ACTIVE", {"poisoned": collector.poisoned})
        if len(self.ids) >= self.warmup + self.repeats:
            collector.poisoned = {"callCount": len(self.ids), "expected": self.warmup + self.repeats}
            raise NativeActivityError("MCPTI_CALL_COUNT_EXCEEDED", collector.poisoned)
        collector.next_id += 1
        identity = collector.next_id
        collector.check(collector.lib.acp_push(identity), "push")
        self.ids.append(identity)
        self.sites.append({"externalId": str(identity), "processId": os.getpid(), "threadId": threading.get_native_id()})
        try:
            return function()
        except BaseException:
            collector.poisoned = {"operation": "invocation", "externalId": str(identity)}
            raise
        finally:
            collector.check(collector.lib.acp_pop(identity), "pop")

    def finish(self):
        collector = self.collector
        if collector.active is not self or collector.poisoned:
            raise NativeActivityError("MCPTI_BATCH_NOT_ACTIVE", {"poisoned": collector.poisoned})
        end_ns = collector.timestamp()
        records = collector.flush(self.raw_path)
        binding = {"schemaVersion": "operator-studio.mcpti-call-binding/v1", "batchStartNs": str(self.begin_ns),
                   "batchEndNs": str(end_ns), "warmup": self.warmup, "repeats": self.repeats,
                   "callIds": [str(x) for x in self.ids], "callSites": self.sites}
        self.binding_path.write_text(json.dumps(binding, separators=(',', ':')) + '\n', encoding='utf-8')
        try:
            result = _analyze(records, self.ids, self.begin_ns, end_ns, self.raw_path, self.sites, self.warmup, self.repeats)
        except (KeyError, TypeError, ValueError, OverflowError) as error:
            collector.poisoned = {"artifact": self._artifact(self.raw_path), "message": str(error)}
            raise NativeActivityError("MCPTI_RECORD_FORMAT_INVALID", collector.poisoned) from error
        evidence = {"schemaVersion": "operator-studio.mcpti-activity-evidence/v1",
                    "artifact": self._artifact(self.raw_path), "setupArtifact": self._artifact(self.setup_path),
                    "callBindingArtifact": self._artifact(self.binding_path), "collection": result.get('collection'),
                    "warmup": self.warmup, "samples": self.repeats, "callCount": len(self.ids),
                    "activityRecordCounts": result.get('activityRecordCounts'),
                    "unscopedApiRecordCount": result.get('unscopedApiRecordCount'),
                    "warnings": result.get('warnings', []), "reasons": result['reasons'],
                    "complete": result['status'] == 'observed'}
        if result['status'] != 'observed':
            collector.poisoned = evidence
            raise NativeActivityError("MCPTI_ACTIVITY_INCOMPLETE", evidence)
        measured = result['calls'][self.warmup:]
        integer_sums = [c['kernelTiming']['sumDurationNs'] for c in measured]
        total_ns = sum(int(value) for value in integer_sums)
        evidence['measuredTotalKernelNs'] = str(total_ns)
        for name in ('kernel', 'memcpy', 'memset', 'allDeviceActivity'):
            key = name + 'Timing'
            evidence[name] = {
                'recordCount': sum(c[key]['recordCount'] for c in measured),
                'sumDurationNs': str(sum(int(c[key]['sumDurationNs']) for c in measured)),
                'sumPerInvocationSpanNs': str(sum(int(c[key]['firstLastSpanNs']) for c in measured)),
                'sumPerInvocationUnionNs': str(sum(int(c[key]['unionDurationNs']) for c in measured)),
                'sumPerInvocationOverlapNs': str(sum(int(c[key]['overlapDurationNs']) for c in measured))}
            if name in ('memcpy', 'memset'):
                evidence[name]['bytes'] = str(sum(int(c[key]['bytes']) for c in measured))
        evidence['hostApiByKind'] = {str(kind): {
            'recordCount': sum(c['hostApiByKind'][str(kind)]['recordCount'] for c in measured),
            'sumDurationNs': str(sum(int(c['hostApiByKind'][str(kind)]['sumDurationNs']) for c in measured))}
            for kind in (4, 5)}
        evidence['interpretation'] = 'Kernel sum is cumulative execution, not end-to-end latency; copy/memset, per-call span/union/overlap and API costs are separate.'
        collector.active = None
        return {**result['kernelSumSummary'], 'valueUs': total_ns / self.repeats / 1000,
                'valuesUs': result['kernelSumValuesUs'], 'integerSampleSumsNs': integer_sums,
                'warmup': self.warmup, 'measurement': dict(MEASUREMENT),
                'timing': self.identity, 'activityEvidence': evidence}
