"use strict";

const BYTES_PER_MIB = 1024 * 1024;

function parseBoundedMib(value, fallbackMib, maximumMib) {
  const bytes = Math.floor(Number(value) * BYTES_PER_MIB);
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= maximumMib * BYTES_PER_MIB
    ? bytes
    : fallbackMib * BYTES_PER_MIB;
}

// Read once at startup. Bounds prevent a configuration typo from allowing
// gigabyte-sized allocations; normalization keeps a valid message queueable.
function readResponsesWsPayloadLimits(env = process.env) {
  const absolute = parseBoundedMib(env.CCH_RESPONSES_WS_ABSOLUTE_REQUEST_LIMIT_MIB, 100, 100);
  const hard = Math.max(
    parseBoundedMib(env.CCH_RESPONSES_WS_HARD_MAX_PAYLOAD_MIB, 128, 128),
    absolute
  );
  const pending = Math.max(parseBoundedMib(env.CCH_RESPONSES_WS_MAX_PENDING_MIB, 128, 128), hard);
  return Object.freeze({ absolute, hard, pending });
}

module.exports = { readResponsesWsPayloadLimits };
