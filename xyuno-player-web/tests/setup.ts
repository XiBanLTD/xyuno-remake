import { afterAll } from 'bun:test';
import { stopEverything } from './cleanup';
afterAll(stopEverything);
