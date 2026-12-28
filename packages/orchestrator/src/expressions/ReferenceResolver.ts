import { AttributePath, ExactNumber, MAX_NESTING, typeNestingOf, types, UNKNOWN } from '@clay/provider';
import { Address, DataAddress, emptyState, ModuleAddress, State } from '@clay/core';
import {
  AttributeValue,
  BoundNode,
  CallNode,
  ConfigError,
  EachReference,
  IndexNode,
  LocalReference,
  ParsedReference,
  PathReference,
  parseReference,
  Position,
  ReferenceNode,
  spell,
  spellIndex,
  spellNamed,
  spellReference,
  Step,
  stepKey,
  VariableReference,
} from '@clay/parser';

import { Instances } from '../instances/Instances';
import { functionCalled } from './functions';
import { Context, dataBlockIn, ImportItem, instanceKeyOf, ModuleCall, moduleOf, resourceBlockIn, unkeyed, WrittenContext } from '../keys';
import { tryAt } from '../place';
import { ModuleInstances } from '../instances/ModuleInstances';
import { asBoolean } from './operators';
import { Planned } from '../values/Planned';
import { Versions } from '../values/Versions';
import { ScopeManager } from '../config/ScopeManager';
import { ConfigFiles } from '../config/ConfigFiles';
import { objectOf, sensitiveOf, tupleOf, Value, valueOf, withSensitive } from '../values/Value';
import { wholeOf } from '../values/sensitive';
import { DataSourceResolver } from './DataSourceResolver';
import { COUNT_INDEX_OUTSIDE, eachOutside } from './references/instance';
import { InstanceKeys } from './references/InstanceKeys';
import { ModuleOutputResolver } from './ModuleOutputResolver';
import { unknownOf, UnresolvedReferenceError } from './UnresolvedReferenceError';
import { readPath } from './readPath';
import { ResourceResolver } from './ResourceResolver';
import { VariableResolver } from './VariableResolver';
import { gathered, withinSize } from './withinSize';
import { Source, WrittenTypes } from './references/WrittenTypes';
import { Evaluator, Reading, READING } from './Evaluator';
import { ForResolver } from './ForResolver';
import { isOperation, OperationResolver } from './OperationResolver';
import { TemplateResolver } from './TemplateResolver';
import { IndexReader, Reader } from './IndexReader';
import { Schemas } from '../providers/Schemas';

const LITERALS = { String: types.string, Number: types.number, Boolean: types.bool };

/** `null` gets no type yet. */
function literal(node: Extract<AttributeValue, { type: 'String' | 'Number' | 'Boolean' | 'Null' }>): Value {
  return node.type === 'Null' ? valueOf(types.dynamic, null) : valueOf(LITERALS[node.type], node.value);
}

/** Through references a value grows deeper than any written, until a walk over it overflows the stack. Its type is at least as deep as its data. */
function withinNesting(node: AttributeValue, value: Value): Value {
  if (typeNestingOf(value.type) > MAX_NESTING) throw new ConfigError(`Nested more than ${MAX_NESTING} levels deep`, node.position);

  return value;
}

function countIndex(where: Context, position: Position): Value {
  const key = instanceKeyOf(where);
  if (typeof key !== 'number') throw new ConfigError(COUNT_INDEX_OUTSIDE, position);

  return valueOf(types.number, ExactNumber.parse(String(key)));
}

function unknownAs(value: Value): Value {
  return withSensitive(valueOf(value.type, UNKNOWN), wholeOf(value));
}

/** In a read by type, a value read by its value is not known either. */
function typeOnly(value: Value, reading: Reading): Value {
  return reading.byType ? unknownAs(value) : value;
}

type OwnReference = Extract<ParsedReference, { kind: 'count' | 'each' | 'path' | 'clay' }>;

const isOwn = (reference: ParsedReference): reference is OwnReference => ['count', 'each', 'path', 'clay'].includes(reference.kind);

export class ReferenceResolver {
  private readonly scopeManager: ScopeManager;
  private readonly instances: Instances;
  private readonly planned: Planned;
  private readonly modules: ModuleInstances;
  private readonly variables: VariableResolver;
  private readonly dataSources: DataSourceResolver;
  private readonly moduleOutputs: ModuleOutputResolver;
  private readonly resources: ResourceResolver;
  private readonly written: WrittenTypes;
  private readonly fors: ForResolver;
  private readonly operations: OperationResolver;
  private readonly templates: TemplateResolver;
  private readonly indexes: IndexReader;
  /** Read once however many read it, by its value as parsed, which one load makes and no other shares. */
  private readonly writtenLocals = new WeakMap<AttributeValue, Value>();
  /** As held by an instance, by its value as parsed, the same way. */
  private readonly writtenValues = new WeakMap<AttributeValue, Value>();

  constructor(
    scopeManager: ScopeManager,
    dataSources: Map<string, Record<string, Value>>,
    schemas: Schemas,
    instances: Instances,
    modules: ModuleInstances,
    planned: Planned,
    private readonly keys: InstanceKeys,
    versions: Versions,
    /** What `file()` reads. */
    private readonly files: ConfigFiles,
    /** Unset in a check, which holds for every workspace. */
    private readonly workspace: string | undefined
  ) {
    this.scopeManager = scopeManager;
    this.instances = instances;
    this.planned = planned;
    this.modules = modules;
    this.variables = new VariableResolver(scopeManager, this);
    this.dataSources = new DataSourceResolver(dataSources, schemas.dataSources, instances, versions);
    this.moduleOutputs = new ModuleOutputResolver(scopeManager, modules, versions);
    this.resources = new ResourceResolver(instances, planned, schemas.resources, versions);
    this.written = new WrittenTypes(scopeManager, schemas, instances, modules);
    // Bound, not wrapped, so a nested read costs no extra stack frame.
    const evaluator: Evaluator = {
      resolveIn: this.resolveIn.bind(this),
      resolveItem: this.resolveItem.bind(this),
      boolean: this.boolean.bind(this),
      byType: this.byType.bind(this),
    };
    this.fors = new ForResolver(evaluator, planned);
    this.operations = new OperationResolver(evaluator);
    this.templates = new TemplateResolver(evaluator);
    this.indexes = new IndexReader(evaluator);
  }

  private resolve(node: ReferenceNode, state: State, context: Context | undefined, reading: Reading): Value {
    const where = context ?? ModuleAddress.root;
    const read: Reader = (steps) => this.readReference(steps, node, state, where, reading);

    return this.indexes.readWith({ node, state, context, reading }, node.value, read);
  }

  /**
   * A key the block's count or for_each does not make is refused where it is read, since an instance not made yet would read as unknown, not
   * missing. A read by type alone checks none, so the result a condition does not pick may name an instance that is not there.
   */
  private readReference(steps: Step[], node: ReferenceNode, state: State, where: Context, reading: Reading): Value {
    const { position } = node;
    const reference = parseReference(steps);
    if (!reading.asWritten) this.keys.of(reference, where, position);
    const { value, path } = reading.asWritten ? this.writtenTarget(reference, where, position) : this.resolveTarget(reference, state, where, position, reading);
    const target = steps.slice(0, steps.length - path.length);

    const read = readPath(typeOnly(value, reading), spellReference(target), path, position);

    // As written, since an index read from a value may be a sensitive key.
    return read.data === null ? { ...read, nullFrom: spellNamed(node) } : read;
  }

  /** Looks up the function first, so an unknown name is refused whatever the arguments are. */
  private resolveCall(node: CallNode, state: State, context: Context | undefined, reading: Reading): Value {
    const called = functionCalled(node);
    const result = typeOnly(
      called(
        node.args.map((arg) => this.resolveItem(arg, state, context, reading)),
        this.files
      ),
      reading
    );

    return readPath(result, spellNamed(node), [], node.position);
  }

  /** A value not known yet is read into by its type, so a step it cannot have is refused at plan. */
  private resolveIndex(node: IndexNode, state: State, context: Context | undefined, reading: Reading): Value {
    const value = this.indexes.indexOf(node.value, { node, state, context, reading });
    const read: Reader = (steps) => readPath(value, spellIndex(node.value), steps, node.position);

    return this.indexes.readWith({ node, state, context, reading }, node.path, read);
  }

  /** The parser only binds a name inside its for, so it always has a value here. */
  private resolveBound(node: BoundNode, state: State, context: Context | undefined, reading: Reading): Value {
    const [first, ...path] = node.value;
    const name = String(stepKey(first));
    const given = reading.given.get(name);
    if (given === undefined) throw new Error(`"${name}" is read as the name a for gives, but no for gives it, which is a bug`);

    const read: Reader = (steps) => readPath(given, name, steps, node.position);

    return this.indexes.readWith({ node, state, context, reading }, path, read);
  }

  private resolveTarget(reference: ParsedReference, state: State, where: Context, position: Position, reading: Reading): { value: Value; path: Step[] } {
    if (reference.kind === 'variable') return { value: this.variable(reference, where, state, reading), path: reference.path };
    if (reference.kind === 'local') return { value: this.local(reference, where), path: reference.path };
    if (reference.kind === 'data') return this.dataSources.resolve(reference, where, position);
    if (reference.kind === 'module') return this.moduleOutputs.resolve(reference, where, position);
    if (reference.kind === 'self') return this.resources.resolveSelf(reference, where, state, position);

    if (isOwn(reference)) return { value: this.ownValue(reference, where, position), path: reference.path };

    return this.resources.resolve(reference, where, state, position);
  }

  /** What the place a reference is read in gives, with nothing else to look up. */
  private ownValue(reference: OwnReference, where: Context, position: Position): Value {
    if (reference.kind === 'count') return countIndex(where, position);
    if (reference.kind === 'each') return this.each(reference, where, position);
    if (reference.kind === 'path') return valueOf(types.string, this.directory(reference, where));

    return valueOf(types.string, this.workspace ?? UNKNOWN);
  }

  private variable(reference: VariableReference, where: Context, state: State, { variable }: Reading): Value {
    return variable?.name === reference.name ? variable.value : this.variables.resolve(reference, where, state);
  }

  /** The graph runs a local before anything that reads it, in every module instance. */
  private local(reference: LocalReference, where: Context): Value {
    const value = this.scopeManager.getLocal(moduleOf(where), reference.name);
    if (value === undefined) throw new Error(`local.${reference.name} was read before it was worked out`);

    return value;
  }

  /** Placed at the local, so a mistake in it is not reported at whatever reads it first. */
  private writtenLocal(reference: LocalReference, where: Context): Value {
    const module = moduleOf(where).module();
    // The graph has already refused one that reads itself.
    const local = this.scopeManager.declaredLocal(module, reference.name);
    const read = this.writtenLocals.get(local.value) ?? tryAt(local.value.position, spell(local), module, () => this.readAsWritten(local.value, module));

    this.writtenLocals.set(local.value, read);
    return read;
  }

  /** Paths are known at load, and a local is read as written in its turn; anything else is unknown, with the marks its declaration gives every instance. */
  private writtenTarget(reference: ParsedReference, where: Context, position: Position): { value: Value; path: Step[] } {
    if (reference.kind === 'path') return this.resolveTarget(reference, emptyState(), where, position, READING);
    if (reference.kind === 'local') return { value: this.writtenLocal(reference, where), path: reference.path };
    // The same check holds for every workspace.
    if (reference.kind === 'clay') return { value: valueOf(types.string, UNKNOWN), path: reference.path };

    const { type, sensitive, from, path } = this.written.typeOf(reference, where, position);
    return { value: withSensitive(valueOf(type, UNKNOWN), [...sensitive, ...from.flatMap((source) => this.marksFrom(source))]), path };
  }

  /** Placed at the value, as a local is. */
  private marksFrom({ value, context, declaration, held, at }: Source): AttributePath[] {
    const readNode = (node: AttributeValue) => this.readAsWritten(node, context);
    const read = this.writtenValues.get(value) ?? tryAt(value.position, declaration, context, () => held(readNode(value), readNode));

    this.writtenValues.set(value, read);
    return sensitiveOf(read).map((path) => [...at, ...path]);
  }

  private each(reference: EachReference, where: Context, position: Position): Value {
    const key = instanceKeyOf(where);
    if (typeof key !== 'string') throw new ConfigError(eachOutside(reference.name), position);
    if (reference.name === 'key') return valueOf(types.string, key);

    // Only a resource or data source instance or a module call has a key, and its for_each is read before anything in the instance.
    const value = this.eachValue(where, key);
    if (value === undefined) throw new Error(`each.value of "${key}" was read before its for_each`);

    return value;
  }

  private eachValue(where: Context, key: string): Value | undefined {
    if (where instanceof ModuleCall) return this.modules.eachValue(where.call, key);
    if (where instanceof DataAddress) return this.instances.eachValue(dataBlockIn(where), key);
    if (where instanceof ImportItem) return this.instances.eachValue(where.block, key);
    if (where instanceof Address) return this.instances.eachValue(resourceBlockIn(where), key);

    return undefined;
  }

  /** Relative to the root, so a state or a plan reads the same on another machine. */
  private directory(reference: PathReference, where: Context): string {
    if (reference.name === 'root') return '.';

    return this.scopeManager.getDirectory(moduleOf(where).module());
  }

  resolveValue(node: AttributeValue, state: State, context?: Context): Value {
    return this.resolveIn(node, state, context, READING);
  }

  /** Reads `var.name` in a module instance, as a reference to it does. */
  resolveVariable(name: string, module: ModuleAddress, state: State): Value {
    return this.variables.resolve({ kind: 'variable', name, path: [] }, module, state);
  }

  /** Reads `var.name` as `value`, for a rule of that variable. */
  resolveWithVariable(node: AttributeValue, state: State, context: ModuleAddress, name: string, value: Value): Value {
    return this.resolveIn(node, state, context, { ...READING, variable: { name, value } });
  }

  /** A reference reads as unknown of the type it will have, and a local as its value read the same way, so one read covers every instance of the block. */
  readAsWritten(node: AttributeValue, context: WrittenContext): Value {
    // Nothing reads the state here.
    return withinNesting(node, this.resolveItem(node, emptyState(), unkeyed(context), { ...READING, asWritten: true }));
  }

  private resolveIn(node: AttributeValue, state: State, context: Context | undefined, reading: Reading): Value {
    return withinSize(node, this.resolveNode(node, state, context, reading));
  }

  /** A literal list is a tuple and a literal map an object. */
  private resolveNode(node: AttributeValue, state: State, context: Context | undefined, reading: Reading): Value {
    if (node.type === 'Reference') return this.resolve(node, state, context, reading);
    if (node.type === 'Bound') return this.resolveBound(node, state, context, reading);
    if (node.type === 'Call') return this.resolveCall(node, state, context, reading);
    if (node.type === 'Index') return this.resolveIndex(node, state, context, reading);
    if (node.type === 'For') return this.fors.resolveFor(node, state, context, reading);
    if (node.type === 'Template') return this.templates.resolveTemplate(node.value, state, context, reading);
    if (node.type === 'List') return this.resolveList(node, state, context, reading);
    if (node.type === 'Map') return this.resolveMap(node, state, context, reading);
    if (isOperation(node)) return this.operations.resolveOperation(node, state, context, reading);

    return literal(node);
  }

  private boolean(node: AttributeValue, who: string, state: State, context: Context | undefined, reading: Reading): Value {
    return asBoolean(who, this.resolveItem(node, state, context, reading), node.position);
  }

  /** Every name, local and call is unknown, so what fails only for the value it would be read with is not refused. */
  private byType(node: AttributeValue, context: Context | undefined, reading: Reading): Value {
    const given = new Map([...reading.given].map(([name, value]) => [name, unknownAs(value)]));

    return this.resolveItem(node, emptyState(), context, { given, asWritten: true, byType: true });
  }

  private resolveList(node: Extract<AttributeValue, { type: 'List' }>, state: State, context: Context | undefined, reading: Reading): Value {
    return tupleOf(gathered(node, node.value, (item) => this.resolveItem(item, state, context, reading)));
  }

  private resolveMap(node: Extract<AttributeValue, { type: 'Map' }>, state: State, context: Context | undefined, reading: Reading): Value {
    const values = gathered(node, Object.values(node.value), (item) => this.resolveItem(item, state, context, reading));

    return objectOf(Object.keys(node.value).map((key, index) => [key, values[index]]));
  }

  /** At plan time an item only the apply knows becomes UNKNOWN by itself, so the rest of its list or map stays known. */
  private resolveItem(value: AttributeValue, state: State, context: Context | undefined, reading: Reading): Value {
    try {
      return this.resolveIn(value, state, context, reading);
    } catch (error) {
      if (!(error instanceof UnresolvedReferenceError && (reading.asWritten || this.planned.isPlanning()))) throw error;
      return unknownOf(error);
    }
  }
}
