import { describe, it, expect } from "bun:test"
import {
  decodeHmrMessage,
  encodeHmrMessage,
  HMR_PROTOCOL_VERSION,
  isHmrClientMessage,
  isHmrServerMessage,
  type HmrMessage,
} from "../src/protocol"

describe("protocol payload validation", () => {
  it("accepts well-formed messages", () => {
    expect(decodeHmrMessage(encodeHmrMessage({ type: "update", modules: ["a.tsx"] }))).toEqual({
      type: "update",
      modules: ["a.tsx"],
    })
    expect(decodeHmrMessage(encodeHmrMessage({ type: "connected", version: 1 }))).toEqual({
      type: "connected",
      version: 1,
    })
  })

  it("round-trips every message type", () => {
    const messages: HmrMessage[] = [
      { type: "connected", version: HMR_PROTOCOL_VERSION },
      { type: "update", modules: ["a.tsx", "b.tsx"] },
      { type: "reload", reason: "graph changed" },
      { type: "reload" },
      { type: "ping" },
      { type: "hello", version: 1 },
      { type: "hello" },
      { type: "pong" },
    ]
    for (const message of messages) {
      expect(decodeHmrMessage(encodeHmrMessage(message))).toEqual(message)
    }
  })

  it("rejects malformed update payloads instead of iterating characters", () => {
    expect(decodeHmrMessage('{"type":"update","modules":"abc"}')).toBeNull()
    expect(decodeHmrMessage('{"type":"update","modules":[1,2]}')).toBeNull()
    expect(decodeHmrMessage('{"type":"update"}')).toBeNull()
    expect(decodeHmrMessage('{"type":"reload","reason":42}')).toBeNull()
    expect(decodeHmrMessage('{"type":"connected"}')).toBeNull()
  })

  it("rejects non-object, unknown-type and malformed reload payloads", () => {
    for (const raw of [
      "null",
      "42",
      '"text"',
      "[]",
      "{}",
      '{"type":42}',
      '{"type":"nope"}',
      '{"type":"update","modules":["ok",3]}',
      '{"type":"update","modules":null}',
      '{"type":"connected","version":"1"}',
      '{"type":"reload","reason":{}}',
      "not json at all",
    ]) {
      expect(decodeHmrMessage(raw)).toBeNull()
    }
    // 合法字符串 reason 与无 reason 都要接受。
    expect(decodeHmrMessage('{"type":"reload","reason":"why"}')).toEqual({
      type: "reload",
      reason: "why",
    })
    expect(decodeHmrMessage('{"type":"reload"}')).toEqual({ type: "reload" })
  })

  it("classifies server and client message types", () => {
    expect(isHmrServerMessage({ type: "connected", version: 1 })).toBe(true)
    expect(isHmrServerMessage({ type: "update", modules: [] })).toBe(true)
    expect(isHmrServerMessage({ type: "reload" })).toBe(true)
    expect(isHmrServerMessage({ type: "ping" })).toBe(true)
    expect(isHmrServerMessage({ type: "hello" })).toBe(false)
    expect(isHmrServerMessage({ type: "pong" })).toBe(false)

    expect(isHmrClientMessage({ type: "hello" })).toBe(true)
    expect(isHmrClientMessage({ type: "pong" })).toBe(true)
    expect(isHmrClientMessage({ type: "update", modules: [] })).toBe(false)
    expect(isHmrClientMessage({ type: "reload" })).toBe(false)
  })
})
