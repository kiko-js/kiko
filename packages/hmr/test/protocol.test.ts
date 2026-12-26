import { describe, it, expect } from "bun:test"
import { decodeHmrMessage, encodeHmrMessage } from "../src/protocol"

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

  it("rejects malformed update payloads instead of iterating characters", () => {
    expect(decodeHmrMessage('{"type":"update","modules":"abc"}')).toBeNull()
    expect(decodeHmrMessage('{"type":"update","modules":[1,2]}')).toBeNull()
    expect(decodeHmrMessage('{"type":"update"}')).toBeNull()
    expect(decodeHmrMessage('{"type":"reload","reason":42}')).toBeNull()
    expect(decodeHmrMessage('{"type":"connected"}')).toBeNull()
  })
})
