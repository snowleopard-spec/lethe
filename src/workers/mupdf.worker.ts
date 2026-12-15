import { expose } from './rpc';
import { MupdfEngine } from '../engines/mupdf/engine';

expose(() => new MupdfEngine());
