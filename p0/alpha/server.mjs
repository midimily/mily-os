import {createServer} from 'node:https';
import {startWeb} from './web-service.mjs';

startWeb(createServer);
