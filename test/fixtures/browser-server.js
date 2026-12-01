// Generated test/tool from test/fixtures/browser-server.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_module_1 = require("node:module");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const helper_values_js_1 = require("../../lib/helper-values.js");
process.once('disconnect', () => process.exit(0));
// Share compiled module bytecode, never module instances, across single-use hosts.
const compileCache = process.argv[2];
if (compileCache)
    (0, node_module_1.enableCompileCache)(compileCache);
(async () => {
    // Drop the phone-facing socket without ending the underlying agent session.
    const streamResponses = new Set();
    if (process.env.PI_DISH_TEST_LIVE_SESSION) {
        const id = process.env.PI_DISH_TEST_LIVE_SESSION;
        const home = process.env.HOME;
        if (!home)
            throw new Error('Browser fixture requires HOME');
        const socketPath = path.join(home, 'bridge.sock');
        const sessionFile = path.join(home, '.pi/agent/sessions/project', `${id}.jsonl`);
        const clients = new Set();
        const ui = new Map();
        let turnInProgress = false;
        const eventLine = (event, data) => JSON.stringify({ type: 'event', event, data }) + '\n';
        const bridge = net.createServer(socket => {
            clients.add(socket);
            socket.on('close', () => clients.delete(socket));
            socket.on('error', () => clients.delete(socket));
            socket.write(JSON.stringify({ type: 'hello', turnInProgress, queue: { steering: [], followUp: [] } }) + '\n');
            for (const request of ui.values())
                socket.write(eventLine('extension_ui_request', request));
            let buffer = '';
            socket.on('data', chunk => {
                buffer += chunk;
                let end;
                while ((end = buffer.indexOf('\n')) >= 0) {
                    const message = JSON.parse(buffer.slice(0, end));
                    buffer = buffer.slice(end + 1);
                    if (!(0, helper_values_js_1.record)(message))
                        throw new Error('Invalid browser fixture command');
                    process.send?.({ type: 'command', message });
                    if (message.command === 'extension_ui_response')
                        ui.delete(String(message.requestId));
                    const data = message.command === 'get_available_models' ? { models: [] }
                        : message.command === 'get_commands' ? [] : {};
                    socket.write(JSON.stringify({ type: 'response', id: message.id, success: true, data }) + '\n');
                }
            });
        });
        await new Promise(resolve => bridge.listen(socketPath, resolve));
        const registry = path.join(home, '.pi/dish/sessions');
        fs.mkdirSync(registry, { recursive: true });
        fs.writeFileSync(path.join(registry, `${id}.json`), JSON.stringify({
            sessionId: id, sessionFile, socketPath, pid: process.pid, cwd: '/fixture/project', name: 'Live fixture',
        }));
        process.on('message', (message) => {
            if (!(0, helper_values_js_1.record)(message))
                throw new Error('Invalid browser fixture event');
            if (message.control === 'kill-streams') {
                const killed = streamResponses.size;
                for (const response of streamResponses)
                    response.destroy();
                streamResponses.clear();
                process.send?.({ type: 'streams-killed', count: killed });
                return;
            }
            const { event, data, entry } = message;
            if (entry)
                fs.appendFileSync(sessionFile, JSON.stringify(entry) + '\n');
            if (event === 'turn_start')
                turnInProgress = true;
            if (event === 'turn_end' || event === 'agent_end')
                turnInProgress = false;
            const value = (0, helper_values_js_1.record)(data) ? data : {};
            if (event === 'extension_ui_request')
                ui.set(String(value.id || value.widgetKey || value.statusKey), data);
            if (event === 'extension_ui_resolved')
                ui.delete(String(value.id));
            if (event)
                for (const socket of clients)
                    socket.write(JSON.stringify({ type: 'event', event, data }) + '\n');
        });
    }
    const server = require('../../server');
    if (compileCache)
        (0, node_module_1.flushCompileCache)();
    if (process.env.PI_DISH_TEST_LIVE_SESSION) {
        server.on('request', (req, res) => {
            if (!req.url || !/\/api\/sessions\/[^/]+\/stream(?:\?|$)/.test(req.url))
                return;
            streamResponses.add(res);
            res.on('close', () => streamResponses.delete(res));
        });
    }
    const ready = () => {
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('Browser fixture server lacks a TCP address');
        process.send?.({ base: `http://127.0.0.1:${address.port}` });
    };
    if (server.listening)
        ready();
    else
        server.once('listening', ready);
})().catch(error => { console.error(error); process.exitCode = 1; });
