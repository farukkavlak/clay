import { Schema } from '@clay/provider';
import { Address, DataAddress, ModuleAddress } from '@clay/core';
import { Graph } from '@clay/graph';
import { AttributeValue, DataBlock, ModuleBlock, OutputBlock, Position, ProvisionerBlock, ResourceBlock, spell, VariableBlock } from '@clay/parser';

import { converted } from '../values/conformValues';
import { countFrom } from '../instances/count';
import { declaredOf, givenTo } from '../values/declared';
import { eachFrom } from '../instances/forEach';
import { Context, ModuleCall, NodeKey } from '../keys';
import { NotKnownYet } from '../instances/NotKnownYet';
import { tryAt, withPlace } from '../place';
import { hidingReason } from '../providers/providerResult';
import { ProviderRegistry } from '../providers/ProviderRegistry';
import { ProvisionerRegistry } from '../providers/ProvisionerRegistry';
import { inOrder, Limit } from '../providers/Limit';
import { ReferenceResolver } from '../expressions/ReferenceResolver';
import { marksOf } from '../values/schemaMarks';
import { ScopeManager } from '../config/ScopeManager';
import { checkWritten } from '../expressions/validations';
import { plainOf, Value } from '../values/Value';
import { GraphNode, ResourceNode } from '../graph/nodes';
import { LoadedModule } from '../config/ModuleLoader';
import { isProvider } from '../graph/providerNodes';
import { Schemas } from '../providers/Schemas';

/** Checks every value once as written, so a block is checked even when it makes no instance. */
export class WrittenCheck {
  constructor(
    private readonly resolver: ReferenceResolver,
    private readonly scopeManager: ScopeManager,
    private readonly schemas: Schemas,
    private readonly providers: ProviderRegistry,
    private readonly provisioners: ProvisionerRegistry,
    private readonly limit: Limit
  ) {}

  /** Runs after names are checked, so each has a type in its schema. */
  async check(loadedModules: LoadedModule[], graph: Graph<GraphNode, NodeKey>): Promise<void> {
    await this.checkBlocks(graph);

    for (const { address, program } of loadedModules) {
      const module = ModuleAddress.unkeyed(address);

      for (const stmt of program) {
        if (stmt.type === 'Output') this.checkOutput(stmt, module);
        if (stmt.type === 'Variable') this.checkVariable(stmt, module);
        if (stmt.type === 'Module') this.checkCall(stmt, module.child(stmt.name));
      }
    }
  }

  /**
   * Each after the locals and blocks it reads, so no check reads down a chain of them, which can be longer than the call stack.
   * The checks stop at the first that fails; providers are asked all at once, and an earlier refusal of theirs comes first.
   */
  private async checkBlocks(graph: Graph<GraphNode, NodeKey>): Promise<void> {
    const asked: Promise<unknown>[] = [];

    try {
      for (const key of graph.passing(isProvider(graph))) asked.push(this.checkNode(graph.getNode(key)));
    } finally {
      await inOrder(asked);
    }
  }

  /** The provider's answer, once the rest is checked. */
  private checkNode(node: GraphNode): Promise<unknown> {
    if (node.kind === 'local') this.read(node.value, node.declaration, ModuleAddress.unkeyed(node.module));
    if (node.kind === 'resource') return this.checkResource(node);
    if (node.kind === 'data') return this.checkData(node.block, ModuleAddress.unkeyed(node.module));

    return Promise.resolve();
  }

  private checkResource({ module, block }: ResourceNode): Promise<unknown> {
    const address = new Address(ModuleAddress.unkeyed(module), block.resourceType, block.name);
    const declaration = spell(block);
    const schema = this.schemas.resources.get(block.resourceType);

    this.checkRepetition(block, declaration, address);
    const given = this.checkAttributes(block.resourceType, block.attributes, schema, declaration, address);
    // Each value is checked before any provider or provisioner is asked.
    const provisioned = (block.provisioners ?? []).map((provisioner) => this.checkProvisioner(provisioner, block, address));
    const asked = [
      this.askProvider(block, block.resourceType, given, schema, address, (type, config) => this.providers.get(type).validate(type, config)),
      ...provisioned.map((ask) => ask()),
    ];
    return inOrder(asked);
  }

  /** As a resource's attributes are checked, in the resource's instance; gives the provisioner's own check, to be asked. */
  private checkProvisioner({ provisionerType: { value: type }, attributes, position }: ProvisionerBlock, block: ResourceBlock, address: Context): () => Promise<void> {
    const schema = this.schemas.provisioners.get(type);
    const given = this.checkAttributes(type, attributes, schema, spell(block), address);

    return () => this.ask(type, given, schema, () => this.provisioners.get(type).validate(plainOf(given)), position, block, address);
  }

  private checkData(block: DataBlock, module: ModuleAddress): Promise<void> {
    const declaration = spell(block);
    const schema = this.schemas.dataSources.get(block.dataSourceType);

    this.checkRepetition(block, declaration, module);
    // In the block, so `each.value` finds its for_each.
    const given = this.checkAttributes(block.dataSourceType, block.attributes, schema, declaration, new DataAddress(module, block.dataSourceType, block.name));
    return this.askProvider(block, block.dataSourceType, given, schema, module, (type, config) => this.providers.reader(type).validateDataSource(type, config));
  }

  /** As the provider receives them: a null sets nothing. */
  private checkAttributes(type: string, attributes: Record<string, AttributeValue>, schema: Schema, declaration: string, context: Context): Record<string, Value> {
    const given: Record<string, Value> = {};

    for (const [name, value] of Object.entries(attributes)) {
      const read = this.read(value, declaration, context);
      const typed = tryAt(value.position, declaration, context, () => converted(type, read, schema[name].type, [name]));
      if (typed.data !== null) given[name] = typed;
    }

    return given;
  }

  /** A value not known yet reaches the provider as unknown, so a block is checked by its provider even when it makes no instance. */
  private async askProvider(
    block: ResourceBlock | DataBlock,
    type: string,
    given: Record<string, Value>,
    schema: Schema,
    context: Context,
    validate: (type: string, config: Record<string, unknown>) => Promise<void>
  ): Promise<void> {
    return this.ask(type, given, schema, () => validate(type, plainOf(given)), block.position, block, context);
  }

  private async ask(
    type: string,
    given: Record<string, Value>,
    schema: Schema,
    validate: () => Promise<void>,
    at: Position,
    block: ResourceBlock | DataBlock,
    context: Context
  ): Promise<void> {
    try {
      await this.limit.run(() => hidingReason(type, [{ sensitive: marksOf(schema, given), values: [plainOf(given)] }], validate));
    } catch (error) {
      throw withPlace(error, at, spell(block), context);
    }
  }

  private checkCall(block: ModuleBlock, module: ModuleAddress): void {
    const declaration = spell(block);
    const call = new ModuleCall(module);

    this.checkRepetition(block, declaration, call.caller);
    // `source` is checked too: it is a string, and no variable may take that name.
    for (const [name, value] of Object.entries(block.attributes)) this.checkGiven(name, value, declaration, call, module);
  }

  private checkOutput(block: OutputBlock, module: ModuleAddress): void {
    const declaration = spell(block);
    const read = this.read(block.value, declaration, module);
    tryAt(block.value.position, declaration, module, () => givenTo('output', block.name, read, declaredOf(block), (node) => this.read(node, declaration, module)));
  }

  /** Its rules are read in the module that declares it, as each instance's are. */
  private checkVariable(variable: VariableBlock, module: ModuleAddress): void {
    const declaration = spell(variable);

    if (variable.attributes.default) this.checkGiven(variable.name, variable.attributes.default, declaration, module, module);
    for (const rule of variable.validations ?? []) tryAt(rule.position, declaration, module, () => checkWritten(rule, (node) => this.read(node, declaration, module)));
  }

  private checkRepetition({ count, forEach }: { count?: AttributeValue; forEach?: AttributeValue }, declaration: string, context: Context): void {
    if (count) this.checkInstances(count, countFrom, declaration, context);
    if (forEach) this.checkInstances(forEach, eachFrom, declaration, context);
  }

  /** A mark from a branch an instance may not take is one it may have, and only a mark for certain refuses. */
  private checkInstances(value: AttributeValue, instancesFrom: (read: Value) => unknown, declaration: string, context: Context): void {
    const read = this.read(value, declaration, context);
    tryAt(value.position, declaration, context, () => {
      try {
        instancesFrom(read);
      } catch (error) {
        if (!(error instanceof NotKnownYet)) throw error;
      }
    });
  }

  private checkGiven(name: string, value: AttributeValue, declaration: string, context: Context, module: ModuleAddress): void {
    const read = this.read(value, declaration, context);
    const declared = this.scopeManager.getVariable(module.module(), name) ?? {};
    tryAt(value.position, declaration, context, () => givenTo('variable', name, read, declared, (node) => this.read(node, declaration, module)));
  }

  private read(value: AttributeValue, declaration: string, context: Context): Value {
    return tryAt(value.position, declaration, context, () => this.resolver.readAsWritten(value, context));
  }
}
