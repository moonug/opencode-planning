import { Schema } from "effect"
import { Rpc } from "@opencode/plugin/rpc"

// The promise RPC contract is portable across processes: method and event
// schemas must be Standard Schema (or JSON Schema), while plain Effect codecs
// are only accepted by the in-process tool registry. Wrap every codec so the
// definition registers and the client infers input/output types.
const portable = <S extends Schema.Codec<unknown, unknown>>(codec: S) => Schema.toStandardSchemaV1(codec)

export const outcomes = Schema.Literals(["submitted", "dismissed", "error"])
export const WebrevRpc = Rpc.define({
  id: "planning-webrev",
  methods: {
    claim: {
      input: portable(Schema.Struct({ id: Schema.String })),
      output: portable(Schema.Struct({ plan: Schema.NullOr(Schema.String) })),
    },
    finish: {
      input: portable(Schema.Struct({ id: Schema.String, outcome: outcomes, text: Schema.String })),
      output: portable(Schema.Struct({ accepted: Schema.Boolean })),
    },
  },
  events: {
    review: { schema: portable(Schema.Struct({ id: Schema.String, sessionID: Schema.String })) },
    cancel: { schema: portable(Schema.Struct({ id: Schema.String })) },
  },
})
