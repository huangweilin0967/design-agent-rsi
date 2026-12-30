/**
 * json-schema-mini.mjs —— 零依赖的 JSON Schema 子集校验器。
 *
 * 覆盖《设计知识提取 V2.0》schema.json 用到的关键字：
 *   $ref（仅限本文件内的 #/JSON Pointer）、$defs、type、enum、const、minLength/maxLength、
 *   minimum/maximum/exclusive*、pattern、minItems/maxItems/uniqueItems、items、
 *   properties、required、additionalProperties、allOf/anyOf/oneOf、not、if/then/else。
 * 其余关键字（title/description/default/examples/$comment/format）忽略。
 *
 * 注意：这是示例包的轻量实现，不追求完整 draft 2020-12 语义；需要严格合规时请换用 ajv。
 */
import { deepEqual } from './lib.mjs';

/** 规范化实例路径，便于报错定位。 */
function joinPath(base, key) {
  return `${base}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

/** 判断实例的 JSON 类型。 */
export function jsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** 匹配 `type` 关键字（integer 可被 number 接受）。 */
function typeMatches(actual, expected) {
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  return actual === expected;
}

/** 在根 schema 内解析 JSON Pointer 引用。 */
function resolveRef(root, ref) {
  if (!ref.startsWith('#')) throw new Error(`仅支持本文件内引用：${ref}`);
  const pointer = ref.slice(1);
  let node = root;
  for (const raw of pointer.split('/').filter(Boolean)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !(key in node)) throw new Error(`无法解析引用：${ref}`);
    node = node[key];
  }
  return node;
}

/**
 * 编译 schema，返回 `validate(instance)` → `{ valid, errors:[{path,message}] }`。
 * @param schema - 要编译的（子）schema。
 * @param root - `$ref` 解析所依据的根 schema；编译 `$defs` 里的子 schema 时传入完整根，默认即 schema 本身。
 */
export function compileSchema(schema, root = schema) {
  const rootSchema = root;
  function validateNode(schema, instance, path, errors) {
    if (schema === true) return;
    if (schema === false) {
      errors.push({ path: path || '/', message: 'schema 为 false，任何值都不允许' });
      return;
    }
    if (schema.$ref) {
      validateNode(resolveRef(rootSchema, schema.$ref), instance, path, errors);
      // draft 2020-12 中 $ref 与同级关键字都会生效；这里也一并校验。
    }
    if (schema.type !== undefined) {
      const actual = jsonType(instance);
      const expected = Array.isArray(schema.type) ? schema.type : [schema.type];
      if (!expected.some((t) => typeMatches(actual, t))) {
        errors.push({ path: path || '/', message: `类型应为 ${expected.join(' | ')}，实际为 ${actual}` });
        return;
      }
    }
    if (schema.enum && !schema.enum.some((v) => deepEqual(v, instance))) {
      errors.push({ path: path || '/', message: `应为枚举值之一：${schema.enum.map((v) => JSON.stringify(v)).join(' | ')}` });
    }
    if (schema.const !== undefined && !deepEqual(schema.const, instance)) {
      errors.push({ path: path || '/', message: `应恒等于 ${JSON.stringify(schema.const)}` });
    }
    if (typeof instance === 'string') {
      const length = Array.from(instance).length;
      if (schema.minLength !== undefined && length < schema.minLength) errors.push({ path: path || '/', message: `长度至少 ${schema.minLength}` });
      if (schema.maxLength !== undefined && length > schema.maxLength) errors.push({ path: path || '/', message: `长度最多 ${schema.maxLength}` });
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(instance)) errors.push({ path: path || '/', message: `不匹配模式 ${schema.pattern}` });
    }
    if (typeof instance === 'number') {
      if (schema.minimum !== undefined && instance < schema.minimum) errors.push({ path: path || '/', message: `应 ≥ ${schema.minimum}` });
      if (schema.maximum !== undefined && instance > schema.maximum) errors.push({ path: path || '/', message: `应 ≤ ${schema.maximum}` });
      if (schema.exclusiveMinimum !== undefined && instance <= schema.exclusiveMinimum) errors.push({ path: path || '/', message: `应 > ${schema.exclusiveMinimum}` });
      if (schema.exclusiveMaximum !== undefined && instance >= schema.exclusiveMaximum) errors.push({ path: path || '/', message: `应 < ${schema.exclusiveMaximum}` });
      if (schema.multipleOf !== undefined && Math.abs(instance / schema.multipleOf - Math.round(instance / schema.multipleOf)) > 1e-9) errors.push({ path: path || '/', message: `应为 ${schema.multipleOf} 的倍数` });
    }
    if (Array.isArray(instance)) {
      if (schema.minItems !== undefined && instance.length < schema.minItems) errors.push({ path: path || '/', message: `元素至少 ${schema.minItems} 个` });
      if (schema.maxItems !== undefined && instance.length > schema.maxItems) errors.push({ path: path || '/', message: `元素最多 ${schema.maxItems} 个` });
      if (schema.uniqueItems) {
        for (let i = 0; i < instance.length; i += 1) {
          for (let j = i + 1; j < instance.length; j += 1) {
            if (deepEqual(instance[i], instance[j])) {
              errors.push({ path: path || '/', message: `元素重复（第 ${i + 1}、${j + 1} 项）` });
              j = instance.length;
              i = instance.length;
            }
          }
        }
      }
      if (schema.items !== undefined) {
        for (const [index, item] of instance.entries()) validateNode(schema.items, item, joinPath(path, index), errors);
      }
      if (schema.prefixItems) {
        for (const [index, sub] of schema.prefixItems.entries()) {
          if (index < instance.length) validateNode(sub, instance[index], joinPath(path, index), errors);
        }
      }
    }
    if (jsonType(instance) === 'object') {
      for (const key of schema.required ?? []) {
        if (!(key in instance)) errors.push({ path: path || '/', message: `缺少必填字段 ${key}` });
      }
      for (const [key, sub] of Object.entries(schema.properties ?? {})) {
        if (key in instance) validateNode(sub, instance[key], joinPath(path, key), errors);
      }
      if (schema.additionalProperties !== undefined) {
        const known = new Set([...Object.keys(schema.properties ?? {}), ...(schema.patternProperties ?? [])]);
        const sub = schema.additionalProperties;
        for (const key of Object.keys(instance)) {
          if (known.has(key)) continue;
          if (sub === false) errors.push({ path: joinPath(path, key), message: '不允许的字段' });
          else if (sub !== true) validateNode(sub, instance[key], joinPath(path, key), errors);
        }
      }
    }
    if (schema.allOf) {
      for (const sub of schema.allOf) validateNode(sub, instance, path, errors);
    }
    if (schema.anyOf) {
      const branchErrors = schema.anyOf.map((sub) => {
        const list = [];
        validateNode(sub, instance, path, list);
        return list;
      });
      if (!branchErrors.some((list) => list.length === 0)) {
        pushBranchErrors(errors, branchErrors, path, 'anyOf');
      }
    }
    if (schema.oneOf) {
      const branchErrors = schema.oneOf.map((sub) => {
        const list = [];
        validateNode(sub, instance, path, list);
        return list;
      });
      const hits = branchErrors.filter((list) => list.length === 0).length;
      if (hits !== 1) {
        errors.push({ path: path || '/', message: `oneOf 应恰好匹配一个分支，实际匹配 ${hits} 个` });
        pushBranchErrors(errors, branchErrors, path, 'oneOf');
      }
    }
    if (schema.not && subValidate(schema.not, instance)) {
      errors.push({ path: path || '/', message: '不满足 not 约束' });
    }
    if (schema.if !== undefined) {
      if (subValidate(schema.if, instance)) {
        if (schema.then) validateNode(schema.then, instance, path, errors);
      } else if (schema.else) validateNode(schema.else, instance, path, errors);
    }
  }
  function subValidate(schema, instance) {
    const errors = [];
    validateNode(schema, instance, '', errors);
    return errors.length === 0;
  }
  /** anyOf/oneOf 整体失败时，把「错得最少的分支」的细节附上，便于定位真正原因。 */
  function pushBranchErrors(errors, branchErrors, path, keyword) {
    const best = branchErrors.filter((list) => list.length > 0).sort((a, b) => a.length - b.length)[0];
    if (!best) return;
    errors.push({ path: path || '/', message: `${keyword} 失败，最接近的分支问题是：${best.slice(0, 3).map((e) => `${e.path || '/'} ${e.message}`).join('；')}` });
  }
  return {
    validate(instance) {
      const errors = [];
      validateNode(schema, instance, '', errors);
      return { valid: errors.length === 0, errors };
    },
  };
}
