import { CreateRequest, ExactNumber, planFromSchema, PlannedChange, PlanRequest, Provider, Schema, types, UpdateRequest } from '@clay/provider';
import { LocalBackend, StateManager } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { apply } from './apply';
import { engineOn, TestEngine } from './engine';

class MockProvider implements Provider {
  readonly name: string = 'mock_provider';
  readonly resources = ['mock_resource'];
  readonly dataSources: string[] = [];
  private createdResources: Map<string, Record<string, unknown>> = new Map();

  async getSchema(_type: string): Promise<Schema> {
    return {
      message: { type: types.string },
      greeting: { type: types.string },
      ref: { type: types.string },
      name: { type: types.string },
      id: { type: types.string, computed: true, kept: true },
    };
  }

  async plan(type: string, request: PlanRequest): Promise<PlannedChange> {
    return planFromSchema(await this.getSchema(type), request);
  }

  async validate(_type: string, _inputs: Record<string, unknown>): Promise<void> {}

  async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    const id = `mock_${Date.now()}_${Math.random()}`;
    this.createdResources.set(id, config);
    return { ...config, id };
  }

  async update(_type: string, { prior, config }: UpdateRequest): Promise<Record<string, unknown>> {
    const id = String(prior.id);
    if (!this.createdResources.has(id)) throw new Error(`Resource ${id} not found`);
    this.createdResources.set(id, config);
    return { ...config, id };
  }

  async delete(_type: string, prior: Record<string, unknown>): Promise<void> {
    this.createdResources.delete(String(prior.id));
  }

  async getDataSourceSchema(): Promise<Schema> {
    return {};
  }

  async validateDataSource(_type: string, _inputs: Record<string, unknown>): Promise<void> {}

  async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return prior;
  }

  async readDataSource(_type: string, _inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    return {};
  }

  getCreatedResources(): Map<string, Record<string, unknown>> {
    return this.createdResources;
  }

  reset(): void {
    this.createdResources.clear();
  }
}

const read = (name: string) => `resource "mock_resource" "read" { name = "${name}" }`;

describe('Orchestrator: Advanced Features', () => {
  let tmpDir: string;
  let orchestrator: TestEngine;
  let mockProvider: MockProvider;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orchestrator-test-'));
    const backend = new LocalBackend(tmpDir);
    const stateManager = new StateManager(backend);
    orchestrator = engineOn(stateManager);
    mockProvider = new MockProvider();
    orchestrator.registerProvider(mockProvider);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('Variable Processing', () => {
    it('should process variables and use them with var.name reference', async () => {
      const config = `
        variable "greeting" {
          default = "Hello World"
        }

        resource "mock_resource" "test" {
          message = var.greeting
        }
      `;

      await apply(orchestrator, config);

      const created = mockProvider.getCreatedResources();
      expect(created.size).toBe(1);

      const [, inputs] = [...created.entries()][0];
      expect(inputs.message).toBe('Hello World');
    });

    it('should throw error for undefined variable', async () => {
      const config = `
        resource "mock_resource" "test" {
          message = var.undefined_var
        }
      `;

      await expect(apply(orchestrator, config)).rejects.toThrow('variable "undefined_var" is not defined');
    });
  });

  describe('String Interpolation', () => {
    it('should interpolate variables in strings', async () => {
      const config = `
        variable "name" {
          default = "Clay"
        }

        variable "version" {
          default = "1.0.0"
        }

        resource "mock_resource" "test" {
          greeting = "Hello \${var.name}! Version: \${var.version}"
        }
      `;

      await apply(orchestrator, config);

      const created = mockProvider.getCreatedResources();
      const [, inputs] = [...created.entries()][0];
      expect(inputs.greeting).toBe('Hello Clay! Version: 1.0.0');
    });

    it('should handle strings without interpolation', async () => {
      const config = `
        resource "mock_resource" "test" {
          message = "Plain text without interpolation"
        }
      `;

      await apply(orchestrator, config);

      const created = mockProvider.getCreatedResources();
      const [, inputs] = [...created.entries()][0];
      expect(inputs.message).toBe('Plain text without interpolation');
    });
  });

  describe('Resource Dependencies', () => {
    it('makes a resource after the one it reads, whichever is written first', async () => {
      const config = `
        resource "mock_resource" "reader" {
          name = "reader"
          ref = mock_resource.read.id
        }

        resource "mock_resource" "read" {
          name = "read"
        }
      `;

      await apply(orchestrator, config);

      const created = [...mockProvider.getCreatedResources()];
      expect(created.map(([, inputs]) => inputs.name)).toEqual(['read', 'reader']);
      expect(created[1][1].ref).toBe(created[0][0]);
    });

    it('gives a new resource the value the one it reads is updated to', async () => {
      await apply(orchestrator, read('before'));

      await apply(orchestrator, `resource "mock_resource" "reader" { ref = mock_resource.read.name }\n${read('after')}`);

      const created = [...mockProvider.getCreatedResources().values()];
      expect(created.map(({ name, ref }) => [name, ref])).toEqual([
        ['after', undefined],
        [undefined, 'after'],
      ]);
    });
  });

  describe('Reference Resolution Errors', () => {
    it('should throw for a reference to a resource the config does not declare', async () => {
      const config = `
        resource "mock_resource" "test" {
          ref = nonexistent_resource.foo.bar
        }
      `;

      await expect(apply(orchestrator, config)).rejects.toThrow('is not declared in the configuration');
    });
  });

  describe('Output Processing', () => {
    it('should process and return outputs with literal values', async () => {
      const config = `
        output "my_string" {
          value = "test_value"
        }
        output "my_number" {
          value = 42
        }
      `;

      const outputs = await apply(orchestrator, config);

      expect(outputs).toEqual({
        my_string: { value: 'test_value', type: types.string },
        my_number: { value: ExactNumber.parse('42'), type: types.number },
      });
    });

    it('should process outputs with resource references', async () => {
      const config = `
        resource "mock_resource" "test" {
          name = "my_resource"
        }
        output "resource_name" {
          value = mock_resource.test.name
        }
      `;

      const outputs = await apply(orchestrator, config);

      expect(outputs.resource_name.value).toBe('my_resource');
    });

    it('should process outputs with string interpolation', async () => {
      const config = `
        variable "env" {
          default = "production"
        }
        output "message" {
          value = "Environment: \${var.env}"
        }
      `;

      const outputs = await apply(orchestrator, config);

      expect(outputs.message.value).toBe('Environment: production');
    });
  });

  describe('Circular Dependency Detection', () => {
    it('should detect direct circular dependency between resources', async () => {
      const config = `
        resource "mock_resource" "a" {
          ref = mock_resource.b.name
        }
        resource "mock_resource" "b" {
          ref = mock_resource.a.name
        }
      `;

      await expect(apply(orchestrator, config)).rejects.toThrow(/cycle detected/);
    });

    it('should detect indirect circular dependency (A -> B -> C -> A)', async () => {
      const config = `
        resource "mock_resource" "a" {
          ref = mock_resource.b.name
        }
        resource "mock_resource" "b" {
          ref = mock_resource.c.name
        }
        resource "mock_resource" "c" {
          ref = mock_resource.a.name
        }
      `;

      await expect(apply(orchestrator, config)).rejects.toThrow(/cycle detected/);
    });

    it('should detect self-reference circular dependency', async () => {
      const config = `
        resource "mock_resource" "self" {
          ref = mock_resource.self.name
        }
      `;

      await expect(apply(orchestrator, config)).rejects.toThrow(/cycle detected/);
    });
  });
});
