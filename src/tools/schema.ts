import { z } from "zod";
import type { JsonSchema } from "../llm/types.js";

export function zodToJsonSchema(schema: z.ZodTypeAny): JsonSchema {
  const json = convert(schema);
  const description = schema.description;
  if (description && json.description === undefined) json.description = description;
  return json;
}

function convert(schema: z.ZodTypeAny): JsonSchema {
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodTypeAny>;
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const [key, value] of Object.entries(shape)) {
      properties[key] = convert(value);
      if (!(value instanceof z.ZodOptional) && !(value instanceof z.ZodDefault)) required.push(key);
    }
    return {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    };
  }
  if (schema instanceof z.ZodString) {
    const out: JsonSchema = { type: "string" };
    for (const check of schema._def.checks ?? []) {
      if (check.kind === "min") out.minLength = check.value;
      if (check.kind === "max") out.maxLength = check.value;
      if (check.kind === "regex") out.pattern = String(check.regex);
    }
    if (schema.description) out.description = schema.description;
    return out;
  }
  if (schema instanceof z.ZodNumber) {
    const out: JsonSchema = { type: "number" };
    for (const check of schema._def.checks ?? []) {
      if (check.kind === "int") out.type = "integer";
      if (check.kind === "min") out.minimum = check.value;
      if (check.kind === "max") out.maximum = check.value;
    }
    if (schema.description) out.description = schema.description;
    return out;
  }
  if (schema instanceof z.ZodBoolean) return { type: "boolean", ...(schema.description ? { description: schema.description } : {}) };
  if (schema instanceof z.ZodArray) {
    return {
      type: "array",
      items: convert(schema.element),
      ...(schema._def.minLength ? { minItems: schema._def.minLength.value } : {}),
      ...(schema._def.maxLength ? { maxItems: schema._def.maxLength.value } : {}),
      ...(schema.description ? { description: schema.description } : {}),
    };
  }
  if (schema instanceof z.ZodEnum) {
    return { type: "string", enum: [...schema.options], ...(schema.description ? { description: schema.description } : {}) };
  }
  if (schema instanceof z.ZodLiteral) {
    const value = schema.value;
    return { const: value, type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string" };
  }
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    const inner = convert(schema._def.innerType);
    if (schema instanceof z.ZodNullable) {
      return { anyOf: [inner, { type: "null" }] };
    }
    return inner;
  }
  if (schema instanceof z.ZodUnion) {
    const options = (schema.options as z.ZodTypeAny[]).map(convert);
    const literals = options.every((option) => option.const !== undefined);
    if (literals) {
      const values = options.map((option) => option.const);
      const kinds = new Set(values.map((value) => typeof value));
      return kinds.size === 1
        ? { type: kinds.has("number") ? "number" : kinds.has("boolean") ? "boolean" : "string", enum: values }
        : { enum: values };
    }
    return { anyOf: options };
  }
  if (schema instanceof z.ZodRecord) {
    return { type: "object", additionalProperties: convert(schema._def.valueType as z.ZodTypeAny) };
  }
  if (schema instanceof z.ZodAny || schema instanceof z.ZodUnknown) {
    return {};
  }
  if (schema instanceof z.ZodEffects) {
    return convert(schema.innerType());
  }
  return {};
}
