// Native ABI comes exclusively from the installed MACA headers. No compilation at runtime.
#include <mcpti/mcpti.h>
#include <array>
#include <cstdlib>
#include <fstream>
#include <mutex>
#include <set>
#include <utility>

namespace {
constexpr size_t BUFFER_BYTES = 4 * 1024 * 1024;
constexpr size_t BUFFER_COUNT = 16;
struct Buffer {
    uint8_t *data = nullptr;
    size_t valid = 0;
    MCcontext context = nullptr;
    uint32_t stream = 0;
    int state = 0; // 0 available, 1 owned by MCPTI, 2 completed
};
std::array<Buffer, BUFFER_COUNT> buffers;
std::mutex mutex;
bool overflow = false;
uint32_t version = 0;
constexpr MCpti_ActivityKind kinds[] = {
    MCPTI_ACTIVITY_KIND_DRIVER, MCPTI_ACTIVITY_KIND_RUNTIME,
    MCPTI_ACTIVITY_KIND_CONCURRENT_KERNEL, MCPTI_ACTIVITY_KIND_EXTERNAL_CORRELATION,
    MCPTI_ACTIVITY_KIND_MEMCPY, MCPTI_ACTIVITY_KIND_MEMSET
};

void request(uint8_t **data, size_t *size, size_t *max_records) {
    std::lock_guard<std::mutex> lock(mutex);
    *data = nullptr; *size = 0; *max_records = 0;
    for (auto &b : buffers) {
        if (b.state == 0) {
            b.state = 1; *data = b.data; *size = BUFFER_BYTES;
            return;
        }
    }
    overflow = true;
}

void complete(MCcontext context, uint32_t stream, uint8_t *data,
              size_t size, size_t valid) {
    std::lock_guard<std::mutex> lock(mutex);
    for (auto &b : buffers) {
        if (b.data == data && b.state == 1 && valid <= size && size <= BUFFER_BYTES) {
            b.context = context; b.stream = stream; b.valid = valid; b.state = 2;
            return;
        }
    }
    overflow = true;
}
} // namespace

extern "C" int acp_version(uint32_t *value) {
    return static_cast<int>(mcptiGetVersion(value));
}

extern "C" int acp_init() {
    // Serialized caller; an attempted initialization cannot register callbacks twice.
    static bool attempted = false;
    static int initialization_result = -4;
    if (attempted) return initialization_result;
    attempted = true;
    for (auto &b : buffers) {
        void *p = nullptr;
        if (posix_memalign(&p, 8, BUFFER_BYTES) != 0) return -1;
        b.data = static_cast<uint8_t *>(p);
    }
    auto rc = mcptiGetVersion(&version);
    if (rc != MCPTI_SUCCESS) return static_cast<int>(rc);
    rc = mcptiActivityRegisterCallbacks(request, complete);
    if (rc != MCPTI_SUCCESS) return static_cast<int>(rc);
    for (auto kind : kinds) {
        rc = mcptiActivityEnable(kind);
        if (rc != MCPTI_SUCCESS) return static_cast<int>(rc);
    }
    initialization_result = 0;
    return 0;
}

extern "C" int acp_push(uint64_t id) {
    return static_cast<int>(mcptiActivityPushExternalCorrelationId(
        MCPTI_EXTERNAL_CORRELATION_KIND_CUSTOM0, id));
}

extern "C" int acp_pop(uint64_t expected) {
    uint64_t actual = 0;
    auto rc = mcptiActivityPopExternalCorrelationId(MCPTI_EXTERNAL_CORRELATION_KIND_CUSTOM0, &actual);
    if (rc != MCPTI_SUCCESS) return static_cast<int>(rc);
    return actual == expected ? 0 : -2;
}

extern "C" uint64_t acp_timestamp() {
    uint64_t timestamp = 0;
    return mcptiGetTimestamp(&timestamp) == MCPTI_SUCCESS ? timestamp : 0;
}

// Caller synchronizes with the ORIGINAL Event sampler before this call.
// Flush, decoding, dropped-record queries and file I/O occur outside timed intervals.
extern "C" int acp_flush(const char *path) {
    // Regular setup/batch capture must not request incomplete activity records.
    const auto flush_rc = mcptiActivityFlushAll(0);
    std::ofstream out(path, std::ios::out | std::ios::trunc);
    if (!out) return -3;
    out << "{\"type\":\"header\",\"schemaVersion\":\"acagemm.mcpti-raw/v2\",\"mcptiVersion\":"
        << version << ",\"flushResult\":" << static_cast<int>(flush_rc)
        << ",\"flushFlags\":0,\"flushPolicy\":\"complete-records-only/v1\""
        << ",\"customKind\":" << static_cast<int>(MCPTI_EXTERNAL_CORRELATION_KIND_CUSTOM0) << "}\n";
    size_t dropped = 0, record_count = 0, other_count = 0;
    int decode_error = 0, drop_error = 0;
    std::set<std::pair<MCcontext, uint32_t>> queues{{nullptr, 0}};
    // No MACA work is submitted by the caller while this function executes.
    for (auto &b : buffers) {
        {
            std::lock_guard<std::mutex> lock(mutex);
            if (b.state != 2) continue;
            queues.emplace(b.context, b.stream);
        }
        MCpti_Activity *record = nullptr;
        while (true) {
            const auto rc = mcptiActivityGetNextRecord(b.data, b.valid, &record);
            if (rc == MCPTI_ERROR_MAX_LIMIT_REACHED) break;
            if (rc != MCPTI_SUCCESS) { decode_error = static_cast<int>(rc); break; }
            ++record_count;
            if (record->kind == MCPTI_ACTIVITY_KIND_CONCURRENT_KERNEL || record->kind == MCPTI_ACTIVITY_KIND_KERNEL) {
                const auto *k = reinterpret_cast<const MCpti_ActivityKernel8 *>(record);
                out << "{\"type\":\"kernel\",\"kind\":" << static_cast<int>(record->kind)
                    << ",\"correlationId\":" << k->correlationId
                    << ",\"startNs\":\"" << k->start << "\",\"endNs\":\"" << k->end
                    << "\",\"deviceId\":" << k->deviceId << ",\"contextId\":" << k->contextId
                    << ",\"streamId\":" << k->streamId << ",\"gridId\":\"" << k->gridId
                    << "\",\"graphNodeId\":\"" << k->graphNodeId << "\",\"graphId\":" << k->graphId << "}\n";
            } else if (record->kind == MCPTI_ACTIVITY_KIND_MEMCPY) {
                const auto *m = reinterpret_cast<const MCpti_ActivityMemcpy5 *>(record);
                out << "{\"type\":\"memcpy\",\"kind\":" << static_cast<int>(m->kind)
                    << ",\"copyKind\":" << static_cast<int>(m->copyKind)
                    << ",\"srcKind\":" << static_cast<int>(m->srcKind) << ",\"dstKind\":" << static_cast<int>(m->dstKind)
                    << ",\"flags\":" << static_cast<int>(m->flags) << ",\"bytes\":\"" << m->bytes
                    << "\",\"startNs\":\"" << m->start << "\",\"endNs\":\"" << m->end
                    << "\",\"deviceId\":" << m->deviceId << ",\"contextId\":" << m->contextId
                    << ",\"streamId\":" << m->streamId << ",\"correlationId\":" << m->correlationId
                    << ",\"runtimeCorrelationId\":" << m->runtimeCorrelationId
                    << ",\"graphNodeId\":\"" << m->graphNodeId << "\",\"graphId\":" << m->graphId << "}\n";
            } else if (record->kind == MCPTI_ACTIVITY_KIND_MEMSET) {
                const auto *m = reinterpret_cast<const MCpti_ActivityMemset4 *>(record);
                out << "{\"type\":\"memset\",\"kind\":" << static_cast<int>(m->kind)
                    << ",\"value\":" << m->value << ",\"bytes\":\"" << m->bytes
                    << "\",\"startNs\":\"" << m->start << "\",\"endNs\":\"" << m->end
                    << "\",\"deviceId\":" << m->deviceId << ",\"contextId\":" << m->contextId
                    << ",\"streamId\":" << m->streamId << ",\"correlationId\":" << m->correlationId
                    << ",\"flags\":" << m->flags << ",\"memoryKind\":" << m->memoryKind
                    << ",\"graphNodeId\":\"" << m->graphNodeId << "\",\"graphId\":" << m->graphId << "}\n";
            } else if (record->kind == MCPTI_ACTIVITY_KIND_DRIVER || record->kind == MCPTI_ACTIVITY_KIND_RUNTIME) {
                const auto *a = reinterpret_cast<const MCpti_ActivityAPI *>(record);
                out << "{\"type\":\"api\",\"kind\":" << static_cast<int>(a->kind)
                    << ",\"cbid\":" << static_cast<unsigned>(a->cbid)
                    << ",\"processId\":" << a->processId << ",\"threadId\":" << a->threadId
                    << ",\"correlationId\":" << a->correlationId
                    << ",\"startNs\":\"" << a->start << "\",\"endNs\":\"" << a->end
                    << "\",\"returnValue\":" << a->returnValue << "}\n";
            } else if (record->kind == MCPTI_ACTIVITY_KIND_EXTERNAL_CORRELATION) {
                const auto *e = reinterpret_cast<const MCpti_ActivityExternalCorrelation *>(record);
                out << "{\"type\":\"external\",\"externalKind\":" << static_cast<int>(e->externalKind)
                    << ",\"externalId\":\"" << e->externalId << "\",\"correlationId\":"
                    << e->correlationId << "}\n";
            } else {
                ++other_count;
            }
        }
        std::lock_guard<std::mutex> lock(mutex);
        b.state = 0;
    }
    for (const auto &q : queues) {
        size_t count = 0;
        const auto rc = mcptiActivityGetNumDroppedRecords(q.first, q.second, &count);
        if (rc != MCPTI_SUCCESS) drop_error = static_cast<int>(rc);
        dropped += count;
        out << "{\"type\":\"dropQuery\",\"context\":\"" << reinterpret_cast<uintptr_t>(q.first)
            << "\",\"streamId\":" << q.second << ",\"result\":" << static_cast<int>(rc)
            << ",\"count\":" << count << "}\n";
    }
    bool overflow_snapshot;
    { std::lock_guard<std::mutex> lock(mutex); overflow_snapshot = overflow; }
    out << "{\"type\":\"footer\",\"recordCount\":" << record_count << ",\"otherRecordCount\":"
        << other_count << ",\"dropped\":" << dropped << ",\"overflow\":" << (overflow_snapshot ? "true" : "false")
        << ",\"decodeError\":" << decode_error << ",\"dropQueryError\":" << drop_error << "}\n";
    out.close();
    return out.fail() ? -3 : 0;
}
