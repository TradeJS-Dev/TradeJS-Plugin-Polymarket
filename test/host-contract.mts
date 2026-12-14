import type { DataInput, DataProviderPlugin } from '@tradejs/types';
import * as plugin from '@tradejs/plugin-polymarket';
plugin satisfies DataProviderPlugin;
declare const inputs: ReturnType<typeof plugin.createObserveInputs>;
inputs satisfies readonly DataInput[];
