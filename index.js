var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __publicField = (obj, key, value) => {
  __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
  return value;
};

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/_internal/utils.mjs
function createNotImplementedError(name) {
  return new Error(`[unenv] ${name} is not implemented yet!`);
}
__name(createNotImplementedError, "createNotImplementedError");
function notImplemented(name) {
  const fn = /* @__PURE__ */ __name(() => {
    throw createNotImplementedError(name);
  }, "fn");
  return Object.assign(fn, { __unenv__: true });
}
__name(notImplemented, "notImplemented");
function notImplementedClass(name) {
  return class {
    __unenv__ = true;
    constructor() {
      throw new Error(`[unenv] ${name} is not implemented yet!`);
    }
  };
}
__name(notImplementedClass, "notImplementedClass");

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/internal/perf_hooks/performance.mjs
var _timeOrigin = globalThis.performance?.timeOrigin ?? Date.now();
var _performanceNow = globalThis.performance?.now ? globalThis.performance.now.bind(globalThis.performance) : () => Date.now() - _timeOrigin;
var nodeTiming = {
  name: "node",
  entryType: "node",
  startTime: 0,
  duration: 0,
  nodeStart: 0,
  v8Start: 0,
  bootstrapComplete: 0,
  environment: 0,
  loopStart: 0,
  loopExit: 0,
  idleTime: 0,
  uvMetricsInfo: {
    loopCount: 0,
    events: 0,
    eventsWaiting: 0
  },
  detail: void 0,
  toJSON() {
    return this;
  }
};
var PerformanceEntry = class {
  __unenv__ = true;
  detail;
  entryType = "event";
  name;
  startTime;
  constructor(name, options) {
    this.name = name;
    this.startTime = options?.startTime || _performanceNow();
    this.detail = options?.detail;
  }
  get duration() {
    return _performanceNow() - this.startTime;
  }
  toJSON() {
    return {
      name: this.name,
      entryType: this.entryType,
      startTime: this.startTime,
      duration: this.duration,
      detail: this.detail
    };
  }
};
__name(PerformanceEntry, "PerformanceEntry");
var PerformanceMark = /* @__PURE__ */ __name(class PerformanceMark2 extends PerformanceEntry {
  entryType = "mark";
  constructor() {
    super(...arguments);
  }
  get duration() {
    return 0;
  }
}, "PerformanceMark");
var PerformanceMeasure = class extends PerformanceEntry {
  entryType = "measure";
};
__name(PerformanceMeasure, "PerformanceMeasure");
var PerformanceResourceTiming = class extends PerformanceEntry {
  entryType = "resource";
  serverTiming = [];
  connectEnd = 0;
  connectStart = 0;
  decodedBodySize = 0;
  domainLookupEnd = 0;
  domainLookupStart = 0;
  encodedBodySize = 0;
  fetchStart = 0;
  initiatorType = "";
  name = "";
  nextHopProtocol = "";
  redirectEnd = 0;
  redirectStart = 0;
  requestStart = 0;
  responseEnd = 0;
  responseStart = 0;
  secureConnectionStart = 0;
  startTime = 0;
  transferSize = 0;
  workerStart = 0;
  responseStatus = 0;
};
__name(PerformanceResourceTiming, "PerformanceResourceTiming");
var PerformanceObserverEntryList = class {
  __unenv__ = true;
  getEntries() {
    return [];
  }
  getEntriesByName(_name, _type) {
    return [];
  }
  getEntriesByType(type) {
    return [];
  }
};
__name(PerformanceObserverEntryList, "PerformanceObserverEntryList");
var Performance = class {
  __unenv__ = true;
  timeOrigin = _timeOrigin;
  eventCounts = /* @__PURE__ */ new Map();
  _entries = [];
  _resourceTimingBufferSize = 0;
  navigation = void 0;
  timing = void 0;
  timerify(_fn, _options) {
    throw createNotImplementedError("Performance.timerify");
  }
  get nodeTiming() {
    return nodeTiming;
  }
  eventLoopUtilization() {
    return {};
  }
  markResourceTiming() {
    return new PerformanceResourceTiming("");
  }
  onresourcetimingbufferfull = null;
  now() {
    if (this.timeOrigin === _timeOrigin) {
      return _performanceNow();
    }
    return Date.now() - this.timeOrigin;
  }
  clearMarks(markName) {
    this._entries = markName ? this._entries.filter((e) => e.name !== markName) : this._entries.filter((e) => e.entryType !== "mark");
  }
  clearMeasures(measureName) {
    this._entries = measureName ? this._entries.filter((e) => e.name !== measureName) : this._entries.filter((e) => e.entryType !== "measure");
  }
  clearResourceTimings() {
    this._entries = this._entries.filter((e) => e.entryType !== "resource" || e.entryType !== "navigation");
  }
  getEntries() {
    return this._entries;
  }
  getEntriesByName(name, type) {
    return this._entries.filter((e) => e.name === name && (!type || e.entryType === type));
  }
  getEntriesByType(type) {
    return this._entries.filter((e) => e.entryType === type);
  }
  mark(name, options) {
    const entry = new PerformanceMark(name, options);
    this._entries.push(entry);
    return entry;
  }
  measure(measureName, startOrMeasureOptions, endMark) {
    let start;
    let end;
    if (typeof startOrMeasureOptions === "string") {
      start = this.getEntriesByName(startOrMeasureOptions, "mark")[0]?.startTime;
      end = this.getEntriesByName(endMark, "mark")[0]?.startTime;
    } else {
      start = Number.parseFloat(startOrMeasureOptions?.start) || this.now();
      end = Number.parseFloat(startOrMeasureOptions?.end) || this.now();
    }
    const entry = new PerformanceMeasure(measureName, {
      startTime: start,
      detail: {
        start,
        end
      }
    });
    this._entries.push(entry);
    return entry;
  }
  setResourceTimingBufferSize(maxSize) {
    this._resourceTimingBufferSize = maxSize;
  }
  addEventListener(type, listener, options) {
    throw createNotImplementedError("Performance.addEventListener");
  }
  removeEventListener(type, listener, options) {
    throw createNotImplementedError("Performance.removeEventListener");
  }
  dispatchEvent(event) {
    throw createNotImplementedError("Performance.dispatchEvent");
  }
  toJSON() {
    return this;
  }
};
__name(Performance, "Performance");
var PerformanceObserver = class {
  __unenv__ = true;
  _callback = null;
  constructor(callback) {
    this._callback = callback;
  }
  takeRecords() {
    return [];
  }
  disconnect() {
    throw createNotImplementedError("PerformanceObserver.disconnect");
  }
  observe(options) {
    throw createNotImplementedError("PerformanceObserver.observe");
  }
  bind(fn) {
    return fn;
  }
  runInAsyncScope(fn, thisArg, ...args) {
    return fn.call(thisArg, ...args);
  }
  asyncId() {
    return 0;
  }
  triggerAsyncId() {
    return 0;
  }
  emitDestroy() {
    return this;
  }
};
__name(PerformanceObserver, "PerformanceObserver");
__publicField(PerformanceObserver, "supportedEntryTypes", []);
var performance = globalThis.performance && "addEventListener" in globalThis.performance ? globalThis.performance : new Performance();

// ../../node_modules/.pnpm/@cloudflare+unenv-preset@2.0.2_unenv@2.0.0-rc.14_workerd@1.20250718.0/node_modules/@cloudflare/unenv-preset/dist/runtime/polyfill/performance.mjs
globalThis.performance = performance;
globalThis.Performance = Performance;
globalThis.PerformanceEntry = PerformanceEntry;
globalThis.PerformanceMark = PerformanceMark;
globalThis.PerformanceMeasure = PerformanceMeasure;
globalThis.PerformanceObserver = PerformanceObserver;
globalThis.PerformanceObserverEntryList = PerformanceObserverEntryList;
globalThis.PerformanceResourceTiming = PerformanceResourceTiming;

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/console.mjs
import { Writable } from "node:stream";

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/mock/noop.mjs
var noop_default = Object.assign(() => {
}, { __unenv__: true });

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/console.mjs
var _console = globalThis.console;
var _ignoreErrors = true;
var _stderr = new Writable();
var _stdout = new Writable();
var log = _console?.log ?? noop_default;
var info = _console?.info ?? log;
var trace = _console?.trace ?? info;
var debug = _console?.debug ?? log;
var table = _console?.table ?? log;
var error = _console?.error ?? log;
var warn = _console?.warn ?? error;
var createTask = _console?.createTask ?? /* @__PURE__ */ notImplemented("console.createTask");
var clear = _console?.clear ?? noop_default;
var count = _console?.count ?? noop_default;
var countReset = _console?.countReset ?? noop_default;
var dir = _console?.dir ?? noop_default;
var dirxml = _console?.dirxml ?? noop_default;
var group = _console?.group ?? noop_default;
var groupEnd = _console?.groupEnd ?? noop_default;
var groupCollapsed = _console?.groupCollapsed ?? noop_default;
var profile = _console?.profile ?? noop_default;
var profileEnd = _console?.profileEnd ?? noop_default;
var time = _console?.time ?? noop_default;
var timeEnd = _console?.timeEnd ?? noop_default;
var timeLog = _console?.timeLog ?? noop_default;
var timeStamp = _console?.timeStamp ?? noop_default;
var Console = _console?.Console ?? /* @__PURE__ */ notImplementedClass("console.Console");
var _times = /* @__PURE__ */ new Map();
var _stdoutErrorHandler = noop_default;
var _stderrErrorHandler = noop_default;

// ../../node_modules/.pnpm/@cloudflare+unenv-preset@2.0.2_unenv@2.0.0-rc.14_workerd@1.20250718.0/node_modules/@cloudflare/unenv-preset/dist/runtime/node/console.mjs
var workerdConsole = globalThis["console"];
var {
  assert,
  clear: clear2,
  // @ts-expect-error undocumented public API
  context,
  count: count2,
  countReset: countReset2,
  // @ts-expect-error undocumented public API
  createTask: createTask2,
  debug: debug2,
  dir: dir2,
  dirxml: dirxml2,
  error: error2,
  group: group2,
  groupCollapsed: groupCollapsed2,
  groupEnd: groupEnd2,
  info: info2,
  log: log2,
  profile: profile2,
  profileEnd: profileEnd2,
  table: table2,
  time: time2,
  timeEnd: timeEnd2,
  timeLog: timeLog2,
  timeStamp: timeStamp2,
  trace: trace2,
  warn: warn2
} = workerdConsole;
Object.assign(workerdConsole, {
  Console,
  _ignoreErrors,
  _stderr,
  _stderrErrorHandler,
  _stdout,
  _stdoutErrorHandler,
  _times
});
var console_default = workerdConsole;

// ../../node_modules/.pnpm/wrangler@3.114.17_@cloudflare+workers-types@4.20260702.1/node_modules/wrangler/_virtual_unenv_global_polyfill-@cloudflare-unenv-preset-node-console
globalThis.console = console_default;

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/internal/process/hrtime.mjs
var hrtime = /* @__PURE__ */ Object.assign(/* @__PURE__ */ __name(function hrtime2(startTime) {
  const now = Date.now();
  const seconds = Math.trunc(now / 1e3);
  const nanos = now % 1e3 * 1e6;
  if (startTime) {
    let diffSeconds = seconds - startTime[0];
    let diffNanos = nanos - startTime[0];
    if (diffNanos < 0) {
      diffSeconds = diffSeconds - 1;
      diffNanos = 1e9 + diffNanos;
    }
    return [diffSeconds, diffNanos];
  }
  return [seconds, nanos];
}, "hrtime"), { bigint: /* @__PURE__ */ __name(function bigint() {
  return BigInt(Date.now() * 1e6);
}, "bigint") });

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/internal/process/process.mjs
import { EventEmitter } from "node:events";

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/internal/tty/read-stream.mjs
import { Socket } from "node:net";
var ReadStream = class extends Socket {
  fd;
  constructor(fd) {
    super();
    this.fd = fd;
  }
  isRaw = false;
  setRawMode(mode) {
    this.isRaw = mode;
    return this;
  }
  isTTY = false;
};
__name(ReadStream, "ReadStream");

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/internal/tty/write-stream.mjs
import { Socket as Socket2 } from "node:net";
var WriteStream = class extends Socket2 {
  fd;
  constructor(fd) {
    super();
    this.fd = fd;
  }
  clearLine(dir3, callback) {
    callback && callback();
    return false;
  }
  clearScreenDown(callback) {
    callback && callback();
    return false;
  }
  cursorTo(x, y, callback) {
    callback && typeof callback === "function" && callback();
    return false;
  }
  moveCursor(dx, dy, callback) {
    callback && callback();
    return false;
  }
  getColorDepth(env2) {
    return 1;
  }
  hasColors(count3, env2) {
    return false;
  }
  getWindowSize() {
    return [this.columns, this.rows];
  }
  columns = 80;
  rows = 24;
  isTTY = false;
};
__name(WriteStream, "WriteStream");

// ../../node_modules/.pnpm/unenv@2.0.0-rc.14/node_modules/unenv/dist/runtime/node/internal/process/process.mjs
var Process = class extends EventEmitter {
  env;
  hrtime;
  nextTick;
  constructor(impl) {
    super();
    this.env = impl.env;
    this.hrtime = impl.hrtime;
    this.nextTick = impl.nextTick;
    for (const prop of [...Object.getOwnPropertyNames(Process.prototype), ...Object.getOwnPropertyNames(EventEmitter.prototype)]) {
      const value = this[prop];
      if (typeof value === "function") {
        this[prop] = value.bind(this);
      }
    }
  }
  emitWarning(warning, type, code) {
    console.warn(`${code ? `[${code}] ` : ""}${type ? `${type}: ` : ""}${warning}`);
  }
  emit(...args) {
    return super.emit(...args);
  }
  listeners(eventName) {
    return super.listeners(eventName);
  }
  #stdin;
  #stdout;
  #stderr;
  get stdin() {
    return this.#stdin ??= new ReadStream(0);
  }
  get stdout() {
    return this.#stdout ??= new WriteStream(1);
  }
  get stderr() {
    return this.#stderr ??= new WriteStream(2);
  }
  #cwd = "/";
  chdir(cwd2) {
    this.#cwd = cwd2;
  }
  cwd() {
    return this.#cwd;
  }
  arch = "";
  platform = "";
  argv = [];
  argv0 = "";
  execArgv = [];
  execPath = "";
  title = "";
  pid = 200;
  ppid = 100;
  get version() {
    return "";
  }
  get versions() {
    return {};
  }
  get allowedNodeEnvironmentFlags() {
    return /* @__PURE__ */ new Set();
  }
  get sourceMapsEnabled() {
    return false;
  }
  get debugPort() {
    return 0;
  }
  get throwDeprecation() {
    return false;
  }
  get traceDeprecation() {
    return false;
  }
  get features() {
    return {};
  }
  get release() {
    return {};
  }
  get connected() {
    return false;
  }
  get config() {
    return {};
  }
  get moduleLoadList() {
    return [];
  }
  constrainedMemory() {
    return 0;
  }
  availableMemory() {
    return 0;
  }
  uptime() {
    return 0;
  }
  resourceUsage() {
    return {};
  }
  ref() {
  }
  unref() {
  }
  umask() {
    throw createNotImplementedError("process.umask");
  }
  getBuiltinModule() {
    return void 0;
  }
  getActiveResourcesInfo() {
    throw createNotImplementedError("process.getActiveResourcesInfo");
  }
  exit() {
    throw createNotImplementedError("process.exit");
  }
  reallyExit() {
    throw createNotImplementedError("process.reallyExit");
  }
  kill() {
    throw createNotImplementedError("process.kill");
  }
  abort() {
    throw createNotImplementedError("process.abort");
  }
  dlopen() {
    throw createNotImplementedError("process.dlopen");
  }
  setSourceMapsEnabled() {
    throw createNotImplementedError("process.setSourceMapsEnabled");
  }
  loadEnvFile() {
    throw createNotImplementedError("process.loadEnvFile");
  }
  disconnect() {
    throw createNotImplementedError("process.disconnect");
  }
  cpuUsage() {
    throw createNotImplementedError("process.cpuUsage");
  }
  setUncaughtExceptionCaptureCallback() {
    throw createNotImplementedError("process.setUncaughtExceptionCaptureCallback");
  }
  hasUncaughtExceptionCaptureCallback() {
    throw createNotImplementedError("process.hasUncaughtExceptionCaptureCallback");
  }
  initgroups() {
    throw createNotImplementedError("process.initgroups");
  }
  openStdin() {
    throw createNotImplementedError("process.openStdin");
  }
  assert() {
    throw createNotImplementedError("process.assert");
  }
  binding() {
    throw createNotImplementedError("process.binding");
  }
  permission = { has: /* @__PURE__ */ notImplemented("process.permission.has") };
  report = {
    directory: "",
    filename: "",
    signal: "SIGUSR2",
    compact: false,
    reportOnFatalError: false,
    reportOnSignal: false,
    reportOnUncaughtException: false,
    getReport: /* @__PURE__ */ notImplemented("process.report.getReport"),
    writeReport: /* @__PURE__ */ notImplemented("process.report.writeReport")
  };
  finalization = {
    register: /* @__PURE__ */ notImplemented("process.finalization.register"),
    unregister: /* @__PURE__ */ notImplemented("process.finalization.unregister"),
    registerBeforeExit: /* @__PURE__ */ notImplemented("process.finalization.registerBeforeExit")
  };
  memoryUsage = Object.assign(() => ({
    arrayBuffers: 0,
    rss: 0,
    external: 0,
    heapTotal: 0,
    heapUsed: 0
  }), { rss: () => 0 });
  mainModule = void 0;
  domain = void 0;
  send = void 0;
  exitCode = void 0;
  channel = void 0;
  getegid = void 0;
  geteuid = void 0;
  getgid = void 0;
  getgroups = void 0;
  getuid = void 0;
  setegid = void 0;
  seteuid = void 0;
  setgid = void 0;
  setgroups = void 0;
  setuid = void 0;
  _events = void 0;
  _eventsCount = void 0;
  _exiting = void 0;
  _maxListeners = void 0;
  _debugEnd = void 0;
  _debugProcess = void 0;
  _fatalException = void 0;
  _getActiveHandles = void 0;
  _getActiveRequests = void 0;
  _kill = void 0;
  _preload_modules = void 0;
  _rawDebug = void 0;
  _startProfilerIdleNotifier = void 0;
  _stopProfilerIdleNotifier = void 0;
  _tickCallback = void 0;
  _disconnect = void 0;
  _handleQueue = void 0;
  _pendingMessage = void 0;
  _channel = void 0;
  _send = void 0;
  _linkedBinding = void 0;
};
__name(Process, "Process");

// ../../node_modules/.pnpm/@cloudflare+unenv-preset@2.0.2_unenv@2.0.0-rc.14_workerd@1.20250718.0/node_modules/@cloudflare/unenv-preset/dist/runtime/node/process.mjs
var globalProcess = globalThis["process"];
var getBuiltinModule = globalProcess.getBuiltinModule;
var { exit, platform, nextTick } = getBuiltinModule(
  "node:process"
);
var unenvProcess = new Process({
  env: globalProcess.env,
  hrtime,
  nextTick
});
var {
  abort,
  addListener,
  allowedNodeEnvironmentFlags,
  hasUncaughtExceptionCaptureCallback,
  setUncaughtExceptionCaptureCallback,
  loadEnvFile,
  sourceMapsEnabled,
  arch,
  argv,
  argv0,
  chdir,
  config,
  connected,
  constrainedMemory,
  availableMemory,
  cpuUsage,
  cwd,
  debugPort,
  dlopen,
  disconnect,
  emit,
  emitWarning,
  env,
  eventNames,
  execArgv,
  execPath,
  finalization,
  features,
  getActiveResourcesInfo,
  getMaxListeners,
  hrtime: hrtime3,
  kill,
  listeners,
  listenerCount,
  memoryUsage,
  on,
  off,
  once,
  pid,
  ppid,
  prependListener,
  prependOnceListener,
  rawListeners,
  release,
  removeAllListeners,
  removeListener,
  report,
  resourceUsage,
  setMaxListeners,
  setSourceMapsEnabled,
  stderr,
  stdin,
  stdout,
  title,
  throwDeprecation,
  traceDeprecation,
  umask,
  uptime,
  version,
  versions,
  domain,
  initgroups,
  moduleLoadList,
  reallyExit,
  openStdin,
  assert: assert2,
  binding,
  send,
  exitCode,
  channel,
  getegid,
  geteuid,
  getgid,
  getgroups,
  getuid,
  setegid,
  seteuid,
  setgid,
  setgroups,
  setuid,
  permission,
  mainModule,
  _events,
  _eventsCount,
  _exiting,
  _maxListeners,
  _debugEnd,
  _debugProcess,
  _fatalException,
  _getActiveHandles,
  _getActiveRequests,
  _kill,
  _preload_modules,
  _rawDebug,
  _startProfilerIdleNotifier,
  _stopProfilerIdleNotifier,
  _tickCallback,
  _disconnect,
  _handleQueue,
  _pendingMessage,
  _channel,
  _send,
  _linkedBinding
} = unenvProcess;
var _process = {
  abort,
  addListener,
  allowedNodeEnvironmentFlags,
  hasUncaughtExceptionCaptureCallback,
  setUncaughtExceptionCaptureCallback,
  loadEnvFile,
  sourceMapsEnabled,
  arch,
  argv,
  argv0,
  chdir,
  config,
  connected,
  constrainedMemory,
  availableMemory,
  cpuUsage,
  cwd,
  debugPort,
  dlopen,
  disconnect,
  emit,
  emitWarning,
  env,
  eventNames,
  execArgv,
  execPath,
  exit,
  finalization,
  features,
  getBuiltinModule,
  getActiveResourcesInfo,
  getMaxListeners,
  hrtime: hrtime3,
  kill,
  listeners,
  listenerCount,
  memoryUsage,
  nextTick,
  on,
  off,
  once,
  pid,
  platform,
  ppid,
  prependListener,
  prependOnceListener,
  rawListeners,
  release,
  removeAllListeners,
  removeListener,
  report,
  resourceUsage,
  setMaxListeners,
  setSourceMapsEnabled,
  stderr,
  stdin,
  stdout,
  title,
  throwDeprecation,
  traceDeprecation,
  umask,
  uptime,
  version,
  versions,
  // @ts-expect-error old API
  domain,
  initgroups,
  moduleLoadList,
  reallyExit,
  openStdin,
  assert: assert2,
  binding,
  send,
  exitCode,
  channel,
  getegid,
  geteuid,
  getgid,
  getgroups,
  getuid,
  setegid,
  seteuid,
  setgid,
  setgroups,
  setuid,
  permission,
  mainModule,
  _events,
  _eventsCount,
  _exiting,
  _maxListeners,
  _debugEnd,
  _debugProcess,
  _fatalException,
  _getActiveHandles,
  _getActiveRequests,
  _kill,
  _preload_modules,
  _rawDebug,
  _startProfilerIdleNotifier,
  _stopProfilerIdleNotifier,
  _tickCallback,
  _disconnect,
  _handleQueue,
  _pendingMessage,
  _channel,
  _send,
  _linkedBinding
};
var process_default = _process;

// ../../node_modules/.pnpm/wrangler@3.114.17_@cloudflare+workers-types@4.20260702.1/node_modules/wrangler/_virtual_unenv_global_polyfill-@cloudflare-unenv-preset-node-process
globalThis.process = process_default;

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/http-exception.js
var HTTPException = /* @__PURE__ */ __name(class extends Error {
  res;
  status;
  /**
  * Creates an instance of `HTTPException`.
  * @param status - HTTP status code for the exception. Defaults to 500.
  * @param options - Additional options for the exception.
  */
  constructor(status = 500, options) {
    super(options?.message, { cause: options?.cause });
    this.res = options?.res;
    this.status = status;
  }
  /**
  * Returns the response object associated with the exception.
  * If a response object is not provided, a new response is created with the error message and status code.
  * @returns The response object.
  */
  getResponse() {
    if (this.res)
      return new Response(this.res.body, {
        status: this.status,
        headers: this.res.headers
      });
    return new Response(this.message, { status: this.status });
  }
}, "HTTPException");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/request/constants.js
var GET_MATCH_RESULT = Symbol();

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/utils/buffer.js
var bufferToFormData = /* @__PURE__ */ __name((arrayBuffer, contentType) => {
  return new Response(arrayBuffer, { headers: { "Content-Type": contentType.replace(/^[^;]+/, (mediaType) => mediaType.toLowerCase()) } }).formData();
}, "bufferToFormData");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/utils/body.js
var MAX_NESTED_OBJECTS = 1e4;
var isRawRequest = /* @__PURE__ */ __name((request) => "headers" in request, "isRawRequest");
var parseBody = /* @__PURE__ */ __name(async (request, options = /* @__PURE__ */ Object.create(null)) => {
  const { all = false, dot = false } = options;
  const mediaType = (isRawRequest(request) ? request.headers : request.raw.headers).get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (mediaType === "multipart/form-data" || mediaType === "application/x-www-form-urlencoded")
    return parseFormData(request, {
      all,
      dot
    });
  return {};
}, "parseBody");
async function parseFormData(request, options) {
  if (!isRawRequest(request) && request.bodyCache.formData)
    return convertFormDataToBodyData(await request.bodyCache.formData, options);
  const headers = isRawRequest(request) ? request.headers : request.raw.headers;
  const arrayBuffer = await request.arrayBuffer();
  const formDataPromise = bufferToFormData(arrayBuffer, headers.get("Content-Type") || "");
  if (!isRawRequest(request))
    request.bodyCache.formData = formDataPromise;
  const formData = await formDataPromise;
  if (formData)
    return convertFormDataToBodyData(formData, options);
  return {};
}
__name(parseFormData, "parseFormData");
function convertFormDataToBodyData(formData, options) {
  const form = /* @__PURE__ */ Object.create(null);
  const nestingState = { count: 0 };
  formData.forEach((value, key) => {
    if (!(options.all || key.endsWith("[]")))
      form[key] = value;
    else
      handleParsingAllValues(form, key, value);
  });
  if (options.dot)
    Object.entries(form).forEach(([key, value]) => {
      if (key.includes(".")) {
        handleParsingNestedValues(form, key, value, nestingState);
        delete form[key];
      }
    });
  return form;
}
__name(convertFormDataToBodyData, "convertFormDataToBodyData");
var handleParsingAllValues = /* @__PURE__ */ __name((form, key, value) => {
  if (form[key] !== void 0) {
    if (Array.isArray(form[key]))
      form[key].push(value);
    else
      form[key] = [form[key], value];
  } else if (!key.endsWith("[]"))
    form[key] = value;
  else
    form[key] = [value];
}, "handleParsingAllValues");
var handleParsingNestedValues = /* @__PURE__ */ __name((form, key, value, state) => {
  if (/(?:^|\.)(?:__proto__|constructor\.prototype)\./.test(key))
    return;
  let nestedForm = form;
  const keys = key.split(".", 34);
  if (keys.length > 33)
    throwNestingLimitExceeded();
  keys.forEach((key2, index) => {
    if (index === keys.length - 1)
      nestedForm[key2] = value;
    else {
      if (!nestedForm[key2] || typeof nestedForm[key2] !== "object" || Array.isArray(nestedForm[key2]) || nestedForm[key2] instanceof File) {
        if (state.count++ >= MAX_NESTED_OBJECTS)
          throwNestingLimitExceeded();
        nestedForm[key2] = /* @__PURE__ */ Object.create(null);
      }
      nestedForm = nestedForm[key2];
    }
  });
}, "handleParsingNestedValues");
var throwNestingLimitExceeded = /* @__PURE__ */ __name(() => {
  throw new Error("Nesting limit exceeded");
}, "throwNestingLimitExceeded");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/utils/url.js
var splitPath = /* @__PURE__ */ __name((path) => {
  const paths = path.split("/");
  if (paths[0] === "")
    paths.shift();
  return paths;
}, "splitPath");
var splitRoutingPath = /* @__PURE__ */ __name((routePath2) => {
  const { groups, path } = extractGroupsFromPath(routePath2);
  const paths = splitPath(path);
  return replaceGroupMarks(paths, groups);
}, "splitRoutingPath");
var extractGroupsFromPath = /* @__PURE__ */ __name((path) => {
  const groups = [];
  path = path.replace(/\{[^}]+\}/g, (match2, index) => {
    const mark = `@${index}`;
    groups.push([mark, match2]);
    return mark;
  });
  return {
    groups,
    path
  };
}, "extractGroupsFromPath");
var replaceGroupMarks = /* @__PURE__ */ __name((paths, groups) => {
  for (let i = groups.length - 1; i >= 0; i--) {
    const [mark] = groups[i];
    for (let j = paths.length - 1; j >= 0; j--)
      if (paths[j].includes(mark)) {
        paths[j] = paths[j].replace(mark, groups[i][1]);
        break;
      }
  }
  return paths;
}, "replaceGroupMarks");
var patternCache = {};
var getPattern = /* @__PURE__ */ __name((label, next) => {
  if (label === "*")
    return "*";
  const match2 = label.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
  if (match2) {
    const cacheKey = `${label}#${next}`;
    if (!patternCache[cacheKey]) {
      if (match2[2])
        patternCache[cacheKey] = next && next[0] !== ":" && next[0] !== "*" ? [
          cacheKey,
          match2[1],
          new RegExp(`^(?:${match2[2]})(?=/${next})`)
        ] : [
          label,
          match2[1],
          new RegExp(`^(?:${match2[2]})$`)
        ];
      else
        patternCache[cacheKey] = [
          label,
          match2[1],
          true
        ];
    }
    return patternCache[cacheKey];
  }
  return null;
}, "getPattern");
var tryDecode = /* @__PURE__ */ __name((str, decoder) => {
  try {
    return decoder(str);
  } catch {
    return str.replace(/(?:%[0-9A-Fa-f]{2})+/g, (match2) => {
      try {
        return decoder(match2);
      } catch {
        return match2;
      }
    });
  }
}, "tryDecode");
var decodeURIWithPreservedPercent = /* @__PURE__ */ __name((value) => decodeURI(value.includes("%25") ? value.replace(/%25/g, "%2525") : value), "decodeURIWithPreservedPercent");
var getPath = /* @__PURE__ */ __name((request) => {
  const url = request.url;
  const start = url.charCodeAt(0) === 47 ? 0 : url.indexOf("/", url.indexOf(":") + 4);
  let i = start;
  for (; i < url.length; i++) {
    const charCode = url.charCodeAt(i);
    if (charCode === 37) {
      const queryIndex = url.indexOf("?", i);
      const hashIndex = url.indexOf("#", i);
      const end = queryIndex === -1 ? hashIndex === -1 ? void 0 : hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);
      const path = url.slice(start, end);
      const decoded = tryDecode(path, decodeURIWithPreservedPercent);
      if (/%(?![0-9A-Fa-f]{2})/.test(path)) {
        const rewritten = new URL("http://localhost");
        rewritten.pathname = decoded.replace(/[\\\t\n\r]/g, encodeURIComponent);
        if (tryDecode(rewritten.pathname, decodeURIWithPreservedPercent) !== decoded)
          return tryDecode(path.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"), decodeURIWithPreservedPercent);
      }
      return decoded;
    } else if (charCode === 63 || charCode === 35)
      break;
  }
  return url.slice(start, i);
}, "getPath");
var getPathNoStrict = /* @__PURE__ */ __name((request) => {
  const result = getPath(request);
  return result.length > 1 && result.at(-1) === "/" ? result.slice(0, -1) : result;
}, "getPathNoStrict");
var mergePath = /* @__PURE__ */ __name((base, sub, ...rest) => {
  if (rest.length)
    sub = mergePath(sub, ...rest);
  return `${base?.[0] === "/" ? "" : "/"}${base}${sub === "/" ? "" : `${base?.at(-1) === "/" ? "" : "/"}${sub?.[0] === "/" ? sub.slice(1) : sub}`}`;
}, "mergePath");
var checkOptionalParameter = /* @__PURE__ */ __name((path) => {
  if (path.charCodeAt(path.length - 1) !== 63 || !path.includes(":"))
    return null;
  const segments = path.split("/");
  const results = [];
  let basePath = "";
  segments.forEach((segment) => {
    if (segment !== "" && !/\:/.test(segment))
      basePath += "/" + segment;
    else if (/\:/.test(segment)) {
      if (segment.charCodeAt(segment.length - 1) === 63) {
        if (results.length === 0 && basePath === "")
          results.push("/");
        else
          results.push(basePath);
        const optionalSegment = segment.slice(0, -1);
        basePath += "/" + optionalSegment;
        results.push(basePath);
      } else
        basePath += "/" + segment;
    }
  });
  return results.filter((v, i, a) => a.indexOf(v) === i);
}, "checkOptionalParameter");
var tryDecodeURIComponent = /* @__PURE__ */ __name((str) => str.indexOf("%") !== -1 ? tryDecode(str, decodeURIComponent_) : str, "tryDecodeURIComponent");
var _decodeURI = /* @__PURE__ */ __name((value) => {
  if (value.indexOf("+") !== -1)
    value = value.replace(/\+/g, " ");
  return tryDecodeURIComponent(value);
}, "_decodeURI");
var _getQueryParam = /* @__PURE__ */ __name((url, key, multiple) => {
  const hashIndex = url.indexOf("#", 8);
  if (hashIndex !== -1)
    url = url.slice(0, hashIndex);
  let encoded;
  if (!multiple && key && !/[%+&=]/.test(key)) {
    const queryIndex = url.indexOf("?", 8);
    let keyIndex2 = queryIndex;
    if (keyIndex2 === -1)
      return;
    if (!url.startsWith(key, keyIndex2 + 1))
      keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    while (keyIndex2 !== -1) {
      const trailingKeyCode = url.charCodeAt(keyIndex2 + key.length + 1);
      if (trailingKeyCode === 61 || trailingKeyCode === 38 || isNaN(trailingKeyCode)) {
        if (keyIndex2 > queryIndex && /(?:^|&)[^=&]*[%+]/.test(url.slice(queryIndex + 1, keyIndex2)))
          break;
        if (trailingKeyCode === 61) {
          const valueIndex = keyIndex2 + key.length + 2;
          const endIndex = url.indexOf("&", valueIndex);
          return _decodeURI(url.slice(valueIndex, endIndex === -1 ? void 0 : endIndex));
        }
        return "";
      }
      keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    }
    encoded = /[%+]/.test(url);
    if (!encoded)
      return;
  }
  const results = /* @__PURE__ */ Object.create(null);
  encoded ??= /[%+]/.test(url);
  let keyIndex = url.indexOf("?", 8);
  while (keyIndex !== -1) {
    const nextKeyIndex = url.indexOf("&", keyIndex + 1);
    let valueIndex = url.indexOf("=", keyIndex);
    if (valueIndex > nextKeyIndex && nextKeyIndex !== -1)
      valueIndex = -1;
    let name = url.slice(keyIndex + 1, valueIndex === -1 ? nextKeyIndex === -1 ? void 0 : nextKeyIndex : valueIndex);
    if (encoded)
      name = _decodeURI(name);
    keyIndex = nextKeyIndex;
    if (name === "")
      continue;
    let value;
    if (valueIndex === -1)
      value = "";
    else {
      value = url.slice(valueIndex + 1, nextKeyIndex === -1 ? void 0 : nextKeyIndex);
      if (encoded)
        value = _decodeURI(value);
    }
    if (multiple) {
      if (!(results[name] && Array.isArray(results[name])))
        results[name] = [];
      results[name].push(value);
    } else
      results[name] ??= value;
  }
  return key ? results[key] : results;
}, "_getQueryParam");
var getQueryParam = _getQueryParam;
var getQueryParams = /* @__PURE__ */ __name((url, key) => {
  return _getQueryParam(url, key, true);
}, "getQueryParams");
var decodeURIComponent_ = decodeURIComponent;

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/request.js
var HonoRequest = /* @__PURE__ */ __name(class {
  /**
  * `.raw` can get the raw Request object.
  *
  * @see {@link https://hono.dev/docs/api/request#raw}
  *
  * @example
  * ```ts
  * // For Cloudflare Workers
  * app.post('/', async (c) => {
  *   const metadata = c.req.raw.cf?.hostMetadata?
  *   ...
  * })
  * ```
  */
  raw;
  #validatedData;
  #matchResult;
  routeIndex = 0;
  /**
  * `.path` can get the pathname of the request.
  *
  * @see {@link https://hono.dev/docs/api/request#path}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const pathname = c.req.path // `/about/me`
  * })
  * ```
  */
  path;
  bodyCache = {};
  constructor(request, path = "/", matchResult = [[]]) {
    this.raw = request;
    this.path = path;
    this.#matchResult = matchResult;
  }
  param(key) {
    return key ? this.#getDecodedParam(key) : this.#getAllDecodedParams();
  }
  #getDecodedParam(key) {
    const paramKey = this.#matchResult[0][this.routeIndex]?.[1][key];
    const param = this.#getParamValue(paramKey);
    return param && tryDecodeURIComponent(param);
  }
  #getAllDecodedParams() {
    const decoded = {};
    const keys = Object.keys(this.#matchResult[0][this.routeIndex]?.[1] ?? {});
    for (const key of keys) {
      const value = this.#getParamValue(this.#matchResult[0][this.routeIndex][1][key]);
      if (value !== void 0)
        decoded[key] = tryDecodeURIComponent(value);
    }
    return decoded;
  }
  #getParamValue(paramKey) {
    return this.#matchResult[1] ? this.#matchResult[1][paramKey] : paramKey;
  }
  query(key) {
    return getQueryParam(this.url, key);
  }
  queries(key) {
    return getQueryParams(this.url, key);
  }
  header(name) {
    if (name)
      return this.raw.headers.get(name) ?? void 0;
    const headerData = /* @__PURE__ */ Object.create(null);
    this.raw.headers.forEach((value, key) => {
      headerData[key] = value;
    });
    return headerData;
  }
  async parseBody(options) {
    return parseBody(this, options);
  }
  #cachedBody = (key) => {
    const { bodyCache, raw: raw2 } = this;
    const cachedBody = bodyCache[key];
    if (cachedBody)
      return cachedBody;
    for (const anyCachedKey in bodyCache)
      return bodyCache[anyCachedKey].then((body) => {
        if (anyCachedKey === "json")
          body = JSON.stringify(body);
        const contentType = anyCachedKey === "formData" ? void 0 : raw2.headers.get("content-type");
        return new Response(body, { headers: contentType ? { "Content-Type": contentType } : void 0 })[key]();
      });
    return bodyCache[key] = raw2[key]();
  };
  /**
  * `.json()` can parse Request body of type `application/json`
  *
  * @see {@link https://hono.dev/docs/api/request#json}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.json()
  * })
  * ```
  */
  json() {
    return this.#cachedBody("text").then((text) => JSON.parse(text));
  }
  /**
  * `.text()` can parse Request body of type `text/plain`
  *
  * @see {@link https://hono.dev/docs/api/request#text}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.text()
  * })
  * ```
  */
  text() {
    return this.#cachedBody("text");
  }
  /**
  * `.arrayBuffer()` parse Request body as an `ArrayBuffer`
  *
  * @see {@link https://hono.dev/docs/api/request#arraybuffer}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.arrayBuffer()
  * })
  * ```
  */
  arrayBuffer() {
    return this.#cachedBody("arrayBuffer");
  }
  /**
  * `.bytes()` parses the request body as a `Uint8Array`.
  *
  * @see {@link https://hono.dev/docs/api/request#bytes}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.bytes()
  * })
  * ```
  */
  bytes() {
    return this.#cachedBody("arrayBuffer").then((buffer) => new Uint8Array(buffer));
  }
  /**
  * Parses the request body as a `Blob`.
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.blob();
  * });
  * ```
  * @see https://hono.dev/docs/api/request#blob
  */
  blob() {
    return this.#cachedBody("blob");
  }
  /**
  * Parses the request body as `FormData`.
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.formData();
  * });
  * ```
  * @see https://hono.dev/docs/api/request#formdata
  */
  formData() {
    return this.#cachedBody("formData");
  }
  /**
  * Adds validated data to the request.
  *
  * @param target - The target of the validation.
  * @param data - The validated data to add.
  */
  addValidatedData(target, data) {
    (this.#validatedData ??= {})[target] = data;
  }
  valid(target) {
    return this.#validatedData?.[target];
  }
  /**
  * `.url` can get the request url strings.
  *
  * @see {@link https://hono.dev/docs/api/request#url}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const url = c.req.url // `http://localhost:8787/about/me`
  *   ...
  * })
  * ```
  */
  get url() {
    return this.raw.url;
  }
  /**
  * `.method` can get the method name of the request.
  *
  * @see {@link https://hono.dev/docs/api/request#method}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const method = c.req.method // `GET`
  * })
  * ```
  */
  get method() {
    return this.raw.method;
  }
  get [GET_MATCH_RESULT]() {
    return this.#matchResult;
  }
  /**
  * `.matchedRoutes` can return a matched route in the handler
  *
  * @deprecated
  *
  * Use matchedRoutes helper defined in "hono/route" instead.
  *
  * @see {@link https://hono.dev/docs/api/request#matchedroutes}
  *
  * @example
  * ```ts
  * app.use('*', async function logger(c, next) {
  *   await next()
  *   c.req.matchedRoutes.forEach(({ handler, method, path }, i) => {
  *     const name = handler.name || (handler.length < 2 ? '[handler]' : '[middleware]')
  *     console.log(
  *       method,
  *       ' ',
  *       path,
  *       ' '.repeat(Math.max(10 - path.length, 0)),
  *       name,
  *       i === c.req.routeIndex ? '<- respond from here' : ''
  *     )
  *   })
  * })
  * ```
  */
  get matchedRoutes() {
    return this.#matchResult[0].map(([[, route]]) => route);
  }
  /**
  * `.routePath` can retrieve the path registered within the handler
  *
  * @deprecated
  *
  * Use routePath helper defined in "hono/route" instead.
  *
  * @see {@link https://hono.dev/docs/api/request#routepath}
  *
  * @example
  * ```ts
  * app.get('/posts/:id', (c) => {
  *   return c.json({ path: c.req.routePath })
  * })
  * ```
  */
  get routePath() {
    return this.#matchResult[0].map(([[, route]]) => route)[this.routeIndex].path;
  }
}, "HonoRequest");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/utils/html.js
var HtmlEscapedCallbackPhase = {
  Stringify: 1,
  BeforeStream: 2,
  Stream: 3
};
var raw = /* @__PURE__ */ __name((value, callbacks) => {
  const escapedString = new String(value);
  escapedString.isEscaped = true;
  escapedString.callbacks = callbacks;
  return escapedString;
}, "raw");
var resolveCallback = /* @__PURE__ */ __name(async (str, phase, preserveCallbacks, context2, buffer) => {
  if (typeof str === "object" && !(str instanceof String)) {
    if (!(str instanceof Promise))
      str = str.toString();
    if (str instanceof Promise)
      str = await str;
  }
  const callbacks = str.callbacks;
  if (!callbacks?.length)
    return Promise.resolve(str);
  if (buffer)
    buffer[0] += str;
  else
    buffer = [str];
  const resStr = Promise.all(callbacks.map((c) => c({
    phase,
    buffer,
    context: context2
  }))).then((res) => Promise.all(res.filter(Boolean).map((str2) => resolveCallback(str2, phase, false, context2, buffer))).then(() => buffer[0]));
  if (preserveCallbacks)
    return raw(await resStr, callbacks);
  else
    return resStr;
}, "resolveCallback");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/context.js
var TEXT_PLAIN = "text/plain; charset=UTF-8";
var setDefaultContentType = /* @__PURE__ */ __name((contentType, headers) => {
  return {
    "Content-Type": contentType,
    ...headers
  };
}, "setDefaultContentType");
var createResponseInstance = /* @__PURE__ */ __name((body, init) => new Response(body, init), "createResponseInstance");
var Context = /* @__PURE__ */ __name(class {
  #rawRequest;
  #req;
  /**
  * `.env` can get bindings (environment variables, secrets, KV namespaces, D1 database, R2 bucket etc.) in Cloudflare Workers.
  *
  * @see {@link https://hono.dev/docs/api/context#env}
  *
  * @example
  * ```ts
  * // Environment object for Cloudflare Workers
  * app.get('*', async c => {
  *   const counter = c.env.COUNTER
  * })
  * ```
  */
  env = {};
  #var;
  finalized = false;
  /**
  * `.error` can get the error object from the middleware if the Handler throws an error.
  *
  * @see {@link https://hono.dev/docs/api/context#error}
  *
  * @example
  * ```ts
  * app.use('*', async (c, next) => {
  *   await next()
  *   if (c.error) {
  *     // do something...
  *   }
  * })
  * ```
  */
  error;
  #status;
  #executionCtx;
  #res;
  #layout;
  #renderer;
  #notFoundHandler;
  #preparedHeaders;
  #matchResult;
  #path;
  /**
  * Creates an instance of the Context class.
  *
  * @param req - The Request object.
  * @param options - Optional configuration options for the context.
  */
  constructor(req, options) {
    this.#rawRequest = req;
    if (options) {
      this.#executionCtx = options.executionCtx;
      this.env = options.env;
      this.#notFoundHandler = options.notFoundHandler;
      this.#path = options.path;
      this.#matchResult = options.matchResult;
    }
  }
  /**
  * `.req` is the instance of {@link HonoRequest}.
  */
  get req() {
    this.#req ??= new HonoRequest(this.#rawRequest, this.#path, this.#matchResult);
    return this.#req;
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#event}
  * The FetchEvent associated with the current request.
  *
  * @throws Will throw an error if the context does not have a FetchEvent.
  */
  get event() {
    if (this.#executionCtx && "respondWith" in this.#executionCtx)
      return this.#executionCtx;
    else
      throw Error("This context has no FetchEvent");
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#executionctx}
  * The ExecutionContext associated with the current request.
  *
  * @throws Will throw an error if the context does not have an ExecutionContext.
  */
  get executionCtx() {
    if (this.#executionCtx)
      return this.#executionCtx;
    else
      throw Error("This context has no ExecutionContext");
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#res}
  * The Response object for the current request.
  */
  get res() {
    return this.#res ||= createResponseInstance(null, { headers: this.#preparedHeaders ??= new Headers() });
  }
  /**
  * Sets the Response object for the current request.
  *
  * @param _res - The Response object to set.
  */
  set res(_res) {
    if (this.#res && _res) {
      _res = createResponseInstance(_res.body, _res);
      for (const [k, v] of this.#res.headers.entries()) {
        if (k === "content-type")
          continue;
        if (k === "set-cookie") {
          const cookies = this.#res.headers.getSetCookie();
          _res.headers.delete("set-cookie");
          for (const cookie of cookies)
            _res.headers.append("set-cookie", cookie);
        } else
          _res.headers.set(k, v);
      }
    }
    this.#res = _res;
    this.finalized = true;
  }
  /**
  * `.render()` can create a response within a layout.
  *
  * @see {@link https://hono.dev/docs/api/context#render-setrenderer}
  *
  * @example
  * ```ts
  * app.get('/', (c) => {
  *   return c.render('Hello!')
  * })
  * ```
  */
  render = (...args) => {
    this.#renderer ??= (content) => this.html(content);
    return this.#renderer(...args);
  };
  /**
  * Sets the layout for the response.
  *
  * @param layout - The layout to set.
  * @returns The layout function.
  */
  setLayout = (layout) => this.#layout = layout;
  /**
  * Gets the current layout for the response.
  *
  * @returns The current layout function.
  */
  getLayout = () => this.#layout;
  /**
  * `.setRenderer()` can set the layout in the custom middleware.
  *
  * @see {@link https://hono.dev/docs/api/context#render-setrenderer}
  *
  * @example
  * ```tsx
  * app.use('*', async (c, next) => {
  *   c.setRenderer((content) => {
  *     return c.html(
  *       <html>
  *         <body>
  *           <p>{content}</p>
  *         </body>
  *       </html>
  *     )
  *   })
  *   await next()
  * })
  * ```
  */
  setRenderer = (renderer) => {
    this.#renderer = renderer;
  };
  /**
  * `.header()` can set headers.
  *
  * @see {@link https://hono.dev/docs/api/context#header}
  *
  * @example
  * ```ts
  * app.get('/welcome', (c) => {
  *   // Set headers
  *   c.header('X-Message', 'Hello!')
  *   c.header('Content-Type', 'text/plain')
  *
  *   // Append multiple headers using the append option (e.g. Vary)
  *   c.header('Vary', 'Accept-Encoding', { append: true })
  *   c.header('Vary', 'User-Agent', { append: true })
  *
  *   return c.body('Thank you for coming')
  * })
  * ```
  */
  header = (name, value, options) => {
    if (this.finalized && !this.#res.bodyUsed)
      this.#res = createResponseInstance(this.#res.body, this.#res);
    const headers = this.#res ? this.#res.headers : this.#preparedHeaders ??= new Headers();
    if (value === void 0)
      headers.delete(name);
    else if (options?.append)
      headers.append(name, value);
    else
      headers.set(name, value);
  };
  status = (status) => {
    this.#status = status;
  };
  /**
  * `.set()` can set the value specified by the key.
  *
  * @see {@link https://hono.dev/docs/api/context#set-get}
  *
  * @example
  * ```ts
  * app.use('*', async (c, next) => {
  *   c.set('message', 'Hono is hot!!')
  *   await next()
  * })
  * ```
  */
  set = (key, value) => {
    this.#var ??= /* @__PURE__ */ new Map();
    this.#var.set(key, value);
  };
  /**
  * `.get()` can use the value specified by the key.
  *
  * @see {@link https://hono.dev/docs/api/context#set-get}
  *
  * @example
  * ```ts
  * app.get('/', (c) => {
  *   const message = c.get('message')
  *   return c.text(`The message is "${message}"`)
  * })
  * ```
  */
  get = (key) => {
    return this.#var ? this.#var.get(key) : void 0;
  };
  /**
  * `.var` can access the value of a variable.
  *
  * @see {@link https://hono.dev/docs/api/context#var}
  *
  * @example
  * ```ts
  * const result = c.var.client.oneMethod()
  * ```
  */
  get var() {
    if (!this.#var)
      return {};
    return Object.fromEntries(this.#var);
  }
  #newResponse(data, arg, headers) {
    let responseHeaders = this.#res ? new Headers(this.#res.headers) : this.#preparedHeaders;
    if (typeof arg === "object" && arg.headers) {
      responseHeaders ??= new Headers();
      for (const [key, value] of new Headers(arg.headers))
        if (key === "set-cookie")
          responseHeaders.append(key, value);
        else
          responseHeaders.set(key, value);
    }
    if (headers) {
      if (!responseHeaders) {
        let count3 = 0;
        for (const k in headers)
          if (++count3 > 1 || typeof headers[k] !== "string") {
            responseHeaders = new Headers();
            break;
          }
      }
      if (responseHeaders)
        for (const k in headers) {
          const v = headers[k];
          if (typeof v === "string")
            responseHeaders.set(k, v);
          else {
            responseHeaders.delete(k);
            for (const v2 of v)
              responseHeaders.append(k, v2);
          }
        }
    }
    const status = typeof arg === "number" ? arg : arg?.status ?? this.#status;
    return createResponseInstance(data, {
      status,
      headers: responseHeaders ?? headers
    });
  }
  newResponse = (...args) => this.#newResponse(...args);
  /**
  * `.body()` can return the HTTP response.
  * You can set headers with `.header()` and set HTTP status code with `.status`.
  * This can also be set in `.text()`, `.json()` and so on.
  *
  * @see {@link https://hono.dev/docs/api/context#body}
  *
  * @example
  * ```ts
  * app.get('/welcome', (c) => {
  *   // Set headers
  *   c.header('X-Message', 'Hello!')
  *   c.header('Content-Type', 'text/plain')
  *   // Set HTTP status code
  *   c.status(201)
  *
  *   // Return the response body
  *   return c.body('Thank you for coming')
  * })
  * ```
  */
  body = (data, arg, headers) => this.#newResponse(data, arg, headers);
  /**
  * `.text()` can render text as `Content-Type:text/plain`.
  *
  * @see {@link https://hono.dev/docs/api/context#text}
  *
  * @example
  * ```ts
  * app.get('/say', (c) => {
  *   return c.text('Hello!')
  * })
  * ```
  */
  text = (text, arg, headers) => {
    return !this.#preparedHeaders && !this.#status && !arg && !headers && !this.finalized ? new Response(text) : this.#newResponse(text, arg, setDefaultContentType(TEXT_PLAIN, headers));
  };
  /**
  * `.json()` can render JSON as `Content-Type:application/json`.
  *
  * @see {@link https://hono.dev/docs/api/context#json}
  *
  * @example
  * ```ts
  * app.get('/api', (c) => {
  *   return c.json({ message: 'Hello!' })
  * })
  * ```
  */
  json = (object, arg, headers) => {
    return this.#newResponse(JSON.stringify(object), arg, setDefaultContentType("application/json", headers));
  };
  html = (html, arg, headers) => {
    const res = /* @__PURE__ */ __name((html2) => this.#newResponse(html2, arg, setDefaultContentType("text/html; charset=UTF-8", headers)), "res");
    return typeof html === "object" ? resolveCallback(html, HtmlEscapedCallbackPhase.Stringify, false, {}).then(res) : res(html);
  };
  /**
  * `.redirect()` can Redirect, default status code is 302.
  *
  * @see {@link https://hono.dev/docs/api/context#redirect}
  *
  * @example
  * ```ts
  * app.get('/redirect', (c) => {
  *   return c.redirect('/')
  * })
  * app.get('/redirect-permanently', (c) => {
  *   return c.redirect('/', 301)
  * })
  * ```
  */
  redirect = (location, status) => {
    const locationString = String(location);
    this.header("Location", !/[^\x00-\xFF]/.test(locationString) ? locationString : encodeURI(locationString));
    return this.newResponse(null, status ?? 302);
  };
  /**
  * `.notFound()` can return the Not Found Response.
  *
  * @see {@link https://hono.dev/docs/api/context#notfound}
  *
  * @example
  * ```ts
  * app.get('/notfound', (c) => {
  *   return c.notFound()
  * })
  * ```
  */
  notFound = () => {
    this.#notFoundHandler ??= () => createResponseInstance();
    return this.#notFoundHandler(this);
  };
}, "Context");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/compose.js
var compose = /* @__PURE__ */ __name((middleware, onError, onNotFound) => {
  return (context2, next) => {
    let index = -1;
    return dispatch(0);
    async function dispatch(i) {
      if (i <= index)
        throw new Error("next() called multiple times");
      index = i;
      let res;
      let isError = false;
      let handler;
      if (middleware[i]) {
        handler = middleware[i][0][0];
        context2.req.routeIndex = i;
      } else
        handler = i === middleware.length && next || void 0;
      if (handler)
        try {
          res = await handler(context2, () => dispatch(i + 1));
        } catch (err) {
          if (err instanceof Error && onError) {
            context2.error = err;
            res = await onError(err, context2);
            isError = true;
          } else
            throw err;
        }
      else if (context2.finalized === false && onNotFound)
        res = await onNotFound(context2);
      if (res && (context2.finalized === false || isError))
        context2.res = res;
      return context2;
    }
    __name(dispatch, "dispatch");
  };
}, "compose");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/helper/route/index.js
var matchedRoutes = /* @__PURE__ */ __name((c) => c.req[GET_MATCH_RESULT][0].map(([[, route]]) => route), "matchedRoutes");
var routePath = /* @__PURE__ */ __name((c, index) => matchedRoutes(c).at(index ?? c.req.routeIndex)?.path ?? "", "routePath");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router.js
var METHODS = [
  "get",
  "post",
  "put",
  "delete",
  "options",
  "patch",
  "query"
];
var MESSAGE_MATCHER_IS_ALREADY_BUILT = "Can not add a route since the matcher is already built.";
var UnsupportedPathError = /* @__PURE__ */ __name(class extends Error {
}, "UnsupportedPathError");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/utils/constants.js
var COMPOSED_HANDLER = "__COMPOSED_HANDLER";

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/utils/mount.js
var countTrailingSlashes = /* @__PURE__ */ __name((path) => {
  let index = path.length;
  while (index > 0 && path.charCodeAt(index - 1) === 47)
    index--;
  return path.length - index;
}, "countTrailingSlashes");
var getPathPrefixLength = /* @__PURE__ */ __name((c, pathPrefix, routePath2) => {
  if (!/[:*]/.test(pathPrefix))
    return pathPrefix.length;
  const path = c.req.path;
  const matchResult = c.req[GET_MATCH_RESULT];
  const paramNames = /* @__PURE__ */ new Set();
  let length = 0;
  for (const part of splitRoutingPath(pathPrefix)) {
    if (part[0] === ":" && part.endsWith("}?"))
      throw new Error(`mount(): Optional regular expression parameters are not supported in "${routePath2}".`);
    const pattern = getPattern(part);
    if (pattern && pattern !== "*") {
      const name = pattern[1];
      if (paramNames.has(name))
        throw new Error(`mount(): Duplicate path parameter "${name}" in "${routePath2}".`);
      paramNames.add(name);
    }
    if (pattern && pattern !== "*" && pattern[2] !== true) {
      const value = matchResult.length === 2 ? matchResult[1][matchResult[0][c.req.routeIndex][1][pattern[1]]] : matchResult[0][c.req.routeIndex][1][pattern[1]];
      length += value.length + 1;
    } else if (pattern || part.endsWith("*")) {
      const end = path.indexOf("/", length + 1);
      length = end === -1 ? path.length : end;
    } else
      length += part.length + 1;
  }
  return length;
}, "getPathPrefixLength");
var createMountedRequest = /* @__PURE__ */ __name((c, pathPrefix, routePath2) => {
  if (/[^/]\*$/.test(routePath2))
    throw new Error(`mount(): Wildcard must follow "/" in "${routePath2}".`);
  const prefixLength = getPathPrefixLength(c, pathPrefix, routePath2);
  const path = c.req.path.slice(prefixLength) || "/";
  if (prefixLength > c.req.path.length || path[0] !== "/" || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path))
    throw new HTTPException(400, { message: "Invalid mounted path" });
  const rawUrl = c.req.raw.url;
  if (/^[^/?#]*\/\/[^/?#\\]*[?#\\]/.test(rawUrl))
    throw new HTTPException(400, { message: "Invalid mounted path" });
  const rawPathEnd = rawUrl.search(/[?#]/);
  const rawTrailingSlashes = countTrailingSlashes(rawPathEnd === -1 ? rawUrl : rawUrl.slice(0, rawPathEnd));
  if (rawTrailingSlashes > 1 && countTrailingSlashes(c.req.path) === rawTrailingSlashes - 1)
    throw new HTTPException(400, { message: "Invalid mounted path" });
  const url = new URL(rawUrl);
  url.pathname = path.replace(/[\\\t\n\r]/g, encodeURIComponent);
  if (path.includes("%")) {
    let decoded;
    try {
      decoded = decodeURI(path);
    } catch {
    }
    if (decoded === void 0) {
      if (tryDecode(url.pathname, (value) => decodeURI(value.replace(/%25/g, "%2525"))) !== path)
        throw new HTTPException(400, { message: "Invalid mounted path" });
    }
  }
  return new Request(url, c.req.raw);
}, "createMountedRequest");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/hono-base.js
var notFoundHandler = /* @__PURE__ */ __name((c) => {
  return c.text("404 Not Found", 404);
}, "notFoundHandler");
var errorHandler = /* @__PURE__ */ __name((err, c) => {
  if ("getResponse" in err) {
    const res = err.getResponse();
    return c.newResponse(res.body, res);
  }
  console.error(err);
  return c.text("Internal Server Error", 500);
}, "errorHandler");
var Hono = /* @__PURE__ */ __name(class Hono2 {
  get;
  post;
  put;
  delete;
  options;
  patch;
  query;
  all;
  on;
  use;
  router;
  getPath;
  _basePath = "/";
  #path = "/";
  routes = [];
  constructor(options = {}) {
    [...METHODS, "all"].forEach((method) => {
      this[method] = (args1, ...args) => {
        const methodName = method.toUpperCase();
        if (typeof args1 === "string")
          this.#path = args1;
        else
          this.#addRoute(methodName, this.#path, args1);
        args.forEach((handler) => {
          this.#addRoute(methodName, this.#path, handler);
        });
        return this;
      };
    });
    this.on = (method, path, ...handlers) => {
      for (const p of [path].flat()) {
        this.#path = p;
        for (const m of [method].flat()) {
          const methodName = m.toUpperCase();
          for (const handler of handlers)
            this.#addRoute(methodName, this.#path, handler);
        }
      }
      return this;
    };
    this.use = (arg1, ...handlers) => {
      if (typeof arg1 === "string")
        this.#path = arg1;
      else {
        this.#path = "*";
        handlers.unshift(arg1);
      }
      handlers.forEach((handler) => {
        this.#addRoute("ALL", this.#path, handler);
      });
      return this;
    };
    const { strict, ...optionsWithoutStrict } = options;
    Object.assign(this, optionsWithoutStrict);
    this.getPath = strict ?? true ? options.getPath ?? getPath : getPathNoStrict;
  }
  #clone() {
    const clone = new Hono2({
      router: this.router,
      getPath: this.getPath
    });
    clone.errorHandler = this.errorHandler;
    clone.#notFoundHandler = this.#notFoundHandler;
    clone.routes = this.routes;
    return clone;
  }
  #notFoundHandler = notFoundHandler;
  errorHandler = errorHandler;
  /**
  * `.route()` allows grouping other Hono instance in routes.
  *
  * @see {@link https://hono.dev/docs/api/routing#grouping}
  *
  * @param {string} path - base Path
  * @param {Hono} app - other Hono instance
  * @returns {Hono} routed Hono instance
  *
  * @example
  * ```ts
  * const app = new Hono()
  * const app2 = new Hono()
  *
  * app2.get("/user", (c) => c.text("user"))
  * app.route("/api", app2) // GET /api/user
  * ```
  */
  route(path, app2) {
    const subApp = this.basePath(path);
    app2.routes.map((r) => {
      let handler;
      if (app2.errorHandler === errorHandler)
        handler = r.handler;
      else {
        handler = /* @__PURE__ */ __name(async (c, next) => (await compose([], app2.errorHandler)(c, () => r.handler(c, next))).res, "handler");
        handler[COMPOSED_HANDLER] = r.handler;
      }
      subApp.#addRoute(r.method, r.path, handler, r.basePath);
    });
    return this;
  }
  /**
  * `.basePath()` allows base paths to be specified.
  *
  * @see {@link https://hono.dev/docs/api/routing#base-path}
  *
  * @param {string} path - base Path
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * const api = new Hono().basePath('/api')
  * ```
  */
  basePath(path) {
    const subApp = this.#clone();
    subApp._basePath = mergePath(this._basePath, path);
    return subApp;
  }
  /**
  * `.onError()` handles an error and returns a customized Response.
  *
  * @see {@link https://hono.dev/docs/api/hono#error-handling}
  *
  * @param {ErrorHandler} handler - request Handler for error
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * app.onError((err, c) => {
  *   console.error(`${err}`)
  *   return c.text('Custom Error Message', 500)
  * })
  * ```
  */
  onError = (handler) => {
    this.errorHandler = handler;
    return this;
  };
  /**
  * `.notFound()` allows you to customize a Not Found Response.
  *
  * @see {@link https://hono.dev/docs/api/hono#not-found}
  *
  * @param {NotFoundHandler} handler - request handler for not-found
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * app.notFound((c) => {
  *   return c.text('Custom 404 Message', 404)
  * })
  * ```
  */
  notFound = (handler) => {
    this.#notFoundHandler = handler;
    return this;
  };
  /**
  * `.mount()` allows you to mount applications built with other frameworks into your Hono application.
  *
  * @deprecated Use `mount()` from `hono/mount` instead. `.mount()` will be removed in v5.
  *
  * @see {@link https://hono.dev/docs/api/hono#mount}
  *
  * @param {string} path - base Path
  * @param {Function} applicationHandler - other Request Handler
  * @param {MountOptions} [options] - options of `.mount()`
  * @returns {Hono} mounted Hono instance
  * @throws {Error} If automatic request rewriting encounters duplicate path parameter names or an optional regular expression parameter.
  * @throws {HTTPException} With status 400 if automatic request rewriting cannot safely preserve the routed path.
  *
  * @example
  * ```ts
  * import { Router as IttyRouter } from 'itty-router'
  * import { Hono } from 'hono'
  * // Create itty-router application
  * const ittyRouter = IttyRouter()
  * // GET /itty-router/hello
  * ittyRouter.get('/hello', () => new Response('Hello from itty-router'))
  *
  * const app = new Hono()
  * app.mount('/itty-router', ittyRouter.handle)
  * ```
  *
  * @example
  * ```ts
  * const app = new Hono()
  * // Send the request to another application without modification.
  * app.mount('/app', anotherApp, {
  *   replaceRequest: (req) => req,
  * })
  * ```
  */
  mount(path, applicationHandler, options) {
    let replaceRequest;
    let optionHandler;
    if (options) {
      if (typeof options === "function")
        optionHandler = options;
      else {
        optionHandler = options.optionHandler;
        if (options.replaceRequest === false)
          replaceRequest = /* @__PURE__ */ __name((request) => request, "replaceRequest");
        else
          replaceRequest = options.replaceRequest;
      }
    }
    const getOptions = optionHandler ? (c) => {
      const options2 = optionHandler(c);
      return Array.isArray(options2) ? options2 : [options2];
    } : (c) => {
      let executionContext = void 0;
      try {
        executionContext = c.executionCtx;
      } catch {
      }
      return [c.env, executionContext];
    };
    const defaultReplaceRequest = /* @__PURE__ */ __name((c) => {
      const mountedRoutePath = routePath(c);
      return createMountedRequest(c, mountedRoutePath.replace(/\/?\*$/, ""), mountedRoutePath);
    }, "defaultReplaceRequest");
    const handler = /* @__PURE__ */ __name(async (c, next) => {
      const res = await applicationHandler(replaceRequest ? replaceRequest(c.req.raw) : defaultReplaceRequest(c), ...getOptions(c));
      if (res)
        return res;
      await next();
    }, "handler");
    this.#addRoute("ALL", mergePath(path, "*"), handler);
    return this;
  }
  #addRoute(method, path, handler, baseRoutePath) {
    path = mergePath(this._basePath, path);
    const r = {
      basePath: baseRoutePath !== void 0 ? mergePath(this._basePath, baseRoutePath) : this._basePath,
      path,
      method,
      handler
    };
    this.router.add(method, path, [handler, r]);
    this.routes.push(r);
  }
  #handleError(err, c) {
    if (err instanceof Error)
      return this.errorHandler(err, c);
    throw err;
  }
  #dispatch(request, executionCtx, env2, method) {
    if (method === "HEAD")
      return (async () => new Response(null, await this.#dispatch(request, executionCtx, env2, "GET")))();
    const path = this.getPath(request, { env: env2 });
    const matchResult = this.router.match(method, path);
    const c = new Context(request, {
      path,
      matchResult,
      env: env2,
      executionCtx,
      notFoundHandler: this.#notFoundHandler
    });
    if (matchResult[0].length === 1) {
      let res;
      try {
        res = matchResult[0][0][0][0](c, async () => {
          c.res = await this.#notFoundHandler(c);
        });
      } catch (err) {
        return this.#handleError(err, c);
      }
      return res instanceof Promise ? res.then((resolved) => resolved || (c.finalized ? c.res : this.#notFoundHandler(c))).catch((err) => this.#handleError(err, c)) : res ?? this.#notFoundHandler(c);
    }
    const composed = compose(matchResult[0], this.errorHandler, this.#notFoundHandler);
    return (async () => {
      try {
        const context2 = await composed(c);
        if (!context2.finalized)
          throw new Error("Context is not finalized. Did you forget to return a Response object or `await next()`?");
        return context2.res;
      } catch (err) {
        return this.#handleError(err, c);
      }
    })();
  }
  /**
  * `.fetch()` will be entry point of your app.
  *
  * @see {@link https://hono.dev/docs/api/hono#fetch}
  *
  * @param {Request} request - request Object of request
  * @param {Env} env - env Object
  * @param {ExecutionContext} executionCtx - context of execution
  * @returns {Response | Promise<Response>} response of request
  *
  */
  fetch = (request, ...rest) => {
    return this.#dispatch(request, rest[1], rest[0], request.method);
  };
  /**
  * `.request()` is a useful method for testing.
  * You can pass a URL or pathname to send a GET request.
  * app will return a Response object.
  * ```ts
  * test('GET /hello is ok', async () => {
  *   const res = await app.request('/hello')
  *   expect(res.status).toBe(200)
  * })
  * ```
  * @see https://hono.dev/docs/api/hono#request
  */
  request = (input, requestInit, Env, executionCtx) => {
    if (input instanceof Request)
      return this.fetch(requestInit ? new Request(input, requestInit) : input, Env, executionCtx);
    input = input.toString();
    return this.fetch(new Request(/^https?:\/\//.test(input) ? input : `http://localhost${mergePath("/", input)}`, requestInit), Env, executionCtx);
  };
  /**
  * `.fire()` automatically adds a global fetch event listener.
  * This can be useful for environments that adhere to the Service Worker API, such as non-ES module Cloudflare Workers.
  * @deprecated
  * Use `fire` from `hono/service-worker` instead.
  * ```ts
  * import { Hono } from 'hono'
  * import { fire } from 'hono/service-worker'
  *
  * const app = new Hono()
  * // ...
  * fire(app)
  * ```
  * @see https://hono.dev/docs/api/hono#fire
  * @see https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
  * @see https://developers.cloudflare.com/workers/reference/migrate-to-module-workers/
  */
  fire = () => {
    addEventListener("fetch", (event) => {
      event.respondWith(this.#dispatch(event.request, event, void 0, event.request.method));
    });
  };
}, "Hono");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/utils.js
var createNullObject = /* @__PURE__ */ __name(() => /* @__PURE__ */ Object.create(null), "createNullObject");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/reg-exp-router/matcher.js
var emptyParam = [];
function match(method, path) {
  const matchers = this.buildAllMatchers();
  const match2 = /* @__PURE__ */ __name((method2, path2) => {
    const matcher = matchers[method2] || matchers["ALL"];
    const staticMatch = matcher[2][path2];
    if (staticMatch)
      return staticMatch;
    const match3 = path2.match(matcher[0]);
    if (!match3)
      return [[], emptyParam];
    const index = match3.indexOf("", 1);
    return [matcher[1][index], match3];
  }, "match");
  this.match = match2;
  return match2(method, path);
}
__name(match, "match");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/reg-exp-router/node.js
var LABEL_REG_EXP_STR = "[^/]+";
var ONLY_WILDCARD_REG_EXP_STR = "[^]*";
var TAIL_WILDCARD_REG_EXP_STR = "(?:|/[^]*)";
var PATH_ERROR = Symbol();
var regExpMetaChars = /* @__PURE__ */ new Set(".\\+*[^]$()");
function compareKey(a, b) {
  if (a.length === 1)
    return b.length === 1 ? a < b ? -1 : 1 : -1;
  if (b.length === 1)
    return 1;
  if (a === "[^]*" || a === "(?:|/[^]*)")
    return b === "[^]*" ? -1 : 1;
  else if (b === "[^]*" || b === "(?:|/[^]*)")
    return -1;
  if (a === "[^/]+")
    return 1;
  else if (b === "[^/]+")
    return -1;
  return a.length === b.length ? a < b ? -1 : 1 : b.length - a.length;
}
__name(compareKey, "compareKey");
var Node = /* @__PURE__ */ __name(class Node2 {
  #index;
  #varIndex;
  #children = createNullObject();
  insert(tokens, index, paramMap, context2, keys) {
    let node = this;
    for (let i = 0, len = tokens.length; i < len; i++) {
      const token = tokens[i];
      const pattern = token.length === 1 ? token === "*" ? i === len - 1 ? [
        "",
        "",
        ONLY_WILDCARD_REG_EXP_STR
      ] : [
        "",
        "",
        LABEL_REG_EXP_STR
      ] : null : token === "/*" ? [
        "",
        "",
        TAIL_WILDCARD_REG_EXP_STR
      ] : token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
      let nextNode;
      if (pattern) {
        const name = pattern[1];
        let regexpStr = pattern[2] || "[^/]+";
        if (name && pattern[2]) {
          if (new RegExp(regexpStr).test(""))
            throw PATH_ERROR;
          regexpStr = regexpStr.replace(/^\((?!\?:)(?=[^)]+\)$)/, "(?:");
          if (/\((?!\?:)/.test(regexpStr))
            throw PATH_ERROR;
          if (regexpStr.length === 1 && regExpMetaChars.has(regexpStr))
            throw PATH_ERROR;
        }
        keys.push(regexpStr);
        nextNode = node.#children[regexpStr];
        if (!nextNode) {
          if (regexpStr !== "[^]*" && regexpStr !== "(?:|/[^]*)") {
            for (const k in node.#children)
              if ((regexpStr.length > 1 || k.length > 1) && k !== "[^]*" && k !== "(?:|/[^]*)")
                throw PATH_ERROR;
          }
          nextNode = node.#children[regexpStr] = new Node2();
        }
        if (name !== "") {
          nextNode.#varIndex ??= context2.varIndex++;
          paramMap.push([name, nextNode.#varIndex]);
        }
      } else {
        keys.push(token);
        nextNode = node.#children[token];
        if (!nextNode) {
          for (const k in node.#children)
            if (k.length > 1 && k !== "[^]*" && k !== "(?:|/[^]*)")
              throw PATH_ERROR;
          nextNode = node.#children[token] = new Node2();
        }
      }
      node = nextNode;
    }
    if (node.#index !== void 0)
      throw PATH_ERROR;
    node.#index = index;
  }
  buildRegExpStr() {
    const strList = Object.keys(this.#children).sort(compareKey).map((k) => {
      const c = this.#children[k];
      const childStr = c.buildRegExpStr();
      return childStr === "" ? "" : (typeof c.#varIndex === "number" ? `(${k})@${c.#varIndex}` : regExpMetaChars.has(k) ? `\\${k}` : k) + childStr;
    }).filter(Boolean);
    if (typeof this.#index === "number" && this.#index !== -1)
      strList.unshift(`#${this.#index}`);
    if (strList.length === 0)
      return "";
    if (strList.length === 1)
      return strList[0];
    return "(?:" + strList.join("|") + ")";
  }
}, "Node");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/reg-exp-router/trie.js
var Trie = /* @__PURE__ */ __name(class {
  #context = { varIndex: 0 };
  #root = new Node();
  #index = 0;
  paths = createNullObject();
  insert(path, isStatic) {
    const keys = [];
    if (isStatic) {
      this.#root.insert(path.split(""), -1, [], this.#context, keys);
      this.paths[path] = [
        -1,
        [],
        keys
      ];
      return;
    }
    const paramAssoc = [];
    const groups = [];
    let markedPath = path;
    for (let i = 0; ; ) {
      let replaced = false;
      markedPath = markedPath.replace(/\{(?:\{[\d,]+\}|[^}])+\}/g, (m) => {
        const mark = `@\\${i}`;
        groups[i] = [mark, m];
        i++;
        replaced = true;
        return mark;
      });
      if (!replaced)
        break;
    }
    const tokens = markedPath.match(/(?::[^\/]+)|(?:\/\*$)|./gs) || [];
    for (let i = groups.length - 1; i >= 0; i--) {
      const [mark] = groups[i];
      for (let j = tokens.length - 1; j >= 0; j--)
        if (tokens[j].indexOf(mark) !== -1) {
          tokens[j] = tokens[j].replace(mark, groups[i][1]);
          break;
        }
    }
    this.#root.insert(tokens, this.#index, paramAssoc, this.#context, keys);
    this.paths[path] = [
      this.#index++,
      paramAssoc,
      keys
    ];
  }
  buildRegExp() {
    let regexp = this.#root.buildRegExpStr();
    if (regexp === "")
      return [
        /^$/,
        [],
        []
      ];
    let captureIndex = 0;
    const indexReplacementMap = [];
    const paramReplacementMap = [];
    regexp = regexp.replace(/#(\d+)|@(\d+)|\.\*\$/g, (_, handlerIndex, paramIndex) => {
      if (handlerIndex !== void 0) {
        indexReplacementMap[++captureIndex] = Number(handlerIndex);
        return "$()";
      }
      if (paramIndex !== void 0) {
        paramReplacementMap[Number(paramIndex)] = ++captureIndex;
        return "";
      }
      return "";
    });
    return [
      new RegExp(`^${regexp}`),
      indexReplacementMap,
      paramReplacementMap
    ];
  }
}, "Trie");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/reg-exp-router/router.js
function endsWithWildcard(keys) {
  const tail = keys[keys.length - 1];
  return tail === "[^]*" || tail === "(?:|/[^]*)";
}
__name(endsWithWildcard, "endsWithWildcard");
function covers(wildcard, target) {
  const last = wildcard.length - 1;
  for (let i = 0; i < last; i++)
    if (wildcard[i] !== target[i])
      return false;
  return wildcard[last] === "[^]*" || target.length === last || target[last] === "/";
}
__name(covers, "covers");
var RegExpRouter = /* @__PURE__ */ __name(class {
  name = "RegExpRouter";
  #handlers;
  #tries;
  constructor() {
    this.#handlers = { ["ALL"]: [] };
    this.#tries = { ["ALL"]: new Trie() };
  }
  #insertPath(method, path) {
    try {
      this.#tries[method].insert(path, !/\*|\/:/.test(path));
    } catch (e) {
      throw e === PATH_ERROR ? new UnsupportedPathError(path) : e;
    }
  }
  add(method, path, handler) {
    const handlers = this.#handlers;
    if (!handlers)
      throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    const tries = this.#tries;
    if (!handlers[method]) {
      tries[method] = new Trie();
      handlers[method] = [...handlers["ALL"]];
      for (const p in tries["ALL"].paths)
        this.#insertPath(method, p);
    }
    if (path === "/*")
      path = "*";
    const methods = method === "ALL" ? Object.keys(handlers) : [method];
    const paths = checkOptionalParameter(path) || [path];
    for (const path2 of paths)
      for (const m of methods) {
        if (!tries[m].paths[path2])
          this.#insertPath(m, path2);
        handlers[m].push([handler, path2]);
      }
  }
  match = match;
  buildAllMatchers() {
    const matchers = createNullObject();
    for (const method of Object.keys(this.#handlers))
      matchers[method] = this.#buildMatcher(method);
    this.#handlers = this.#tries = void 0;
    return matchers;
  }
  #buildMatcher(method) {
    const handlers = this.#handlers[method];
    const trie = this.#tries[method];
    const staticMap = createNullObject();
    const handlerData = [];
    const [regexp, indexReplacementMap, paramReplacementMap] = trie.buildRegExp();
    const own = createNullObject();
    const entries = handlers.map(([h, p], i) => {
      (own[p] ??= []).push(i);
      return [h, trie.paths[p][1].reduceRight((map, [key, varIndex]) => {
        map[key] = paramReplacementMap[varIndex];
        return map;
      }, createNullObject())];
    });
    const wildcards = Object.keys(own).filter((p) => endsWithWildcard(trie.paths[p][2]));
    for (const path in trie.paths) {
      const [index, , keys] = trie.paths[path];
      const indexes = [...own[path]];
      for (const p of wildcards)
        if (p !== path && covers(trie.paths[p][2], keys))
          indexes.push(...own[p]);
      const data = indexes.sort((a, b) => a - b).map((i) => entries[i]);
      if (index === -1) {
        const last = Math.max(-1, ...data.flatMap(([, map]) => Object.values(map)));
        staticMap[path] = [data, last === -1 ? emptyParam : path.match(regexp).slice(0, last + 1)];
      } else
        handlerData[index] = data;
    }
    return [
      regexp,
      indexReplacementMap.map((i) => handlerData[i]),
      staticMap
    ];
  }
}, "RegExpRouter");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/smart-router/router.js
var SmartRouter = /* @__PURE__ */ __name(class {
  name = "SmartRouter";
  #routers = [];
  #routes = [];
  constructor(init) {
    this.#routers = init.routers;
  }
  add(method, path, handler) {
    if (!this.#routes)
      throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    this.#routes.push([
      method,
      path,
      handler
    ]);
  }
  match(method, path) {
    if (!this.#routes)
      throw new Error("Fatal error");
    const routers = this.#routers;
    const routes = this.#routes;
    const len = routers.length;
    let i = 0;
    let res;
    for (; i < len; i++) {
      const router = routers[i];
      try {
        for (let i2 = 0, len2 = routes.length; i2 < len2; i2++)
          router.add(...routes[i2]);
        res = router.match(method, path);
      } catch (e) {
        if (e instanceof UnsupportedPathError)
          continue;
        throw e;
      }
      this.match = router.match.bind(router);
      this.#routers = [router];
      this.#routes = void 0;
      break;
    }
    if (i === len)
      throw new Error("Fatal error");
    this.name = `SmartRouter + ${this.activeRouter.name}`;
    return res;
  }
  get activeRouter() {
    if (this.#routes || this.#routers.length !== 1)
      throw new Error("No active router has been determined yet.");
    return this.#routers[0];
  }
}, "SmartRouter");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/trie-router/node.js
var emptyParams = createNullObject();
var order = 0;
var Node3 = /* @__PURE__ */ __name(class Node4 {
  #methods = [];
  #children = createNullObject();
  #patterns = [];
  #pattern;
  #params = emptyParams;
  insert(method, path, handler) {
    let curNode = this;
    const parts = splitRoutingPath(path);
    const possibleKeys = /* @__PURE__ */ new Set();
    let i = 0;
    for (const p of parts) {
      const nextP = parts[++i];
      const pattern = getPattern(p, nextP) || (nextP === void 0 && p && p.indexOf("*") === p.length - 1 ? p : null);
      const isParam = Array.isArray(pattern);
      const key = isParam ? pattern[0] : pattern || p;
      const child = curNode.#children[key] ||= new Node4();
      if (pattern && !child.#pattern) {
        child.#pattern = pattern;
        curNode.#patterns.push(child);
      }
      curNode = child;
      if (isParam)
        possibleKeys.add(pattern[1]);
    }
    const methodMap = createNullObject();
    methodMap[method] = {
      handler,
      possibleKeys: [...possibleKeys],
      score: ++order
    };
    curNode.#methods.push(methodMap);
  }
  #pushHandlerSets(handlerSets, node, method, nodeParams, params) {
    for (let i = 0, len = node.#methods.length; i < len; i++) {
      const m = node.#methods[i];
      const handlerSet = m[method] || m["ALL"];
      if (handlerSet) {
        handlerSet.params = createNullObject();
        handlerSets.push(handlerSet);
        for (let i2 = 0, len2 = handlerSet.possibleKeys.length; i2 < len2; i2++) {
          const key = handlerSet.possibleKeys[i2];
          handlerSet.params[key] = params?.[key] && !i2 ? params[key] : nodeParams[key] ?? params?.[key];
        }
      }
    }
  }
  search(method, path) {
    const handlerSets = [];
    this.#params = emptyParams;
    let curNodes = [this];
    const parts = splitPath(path);
    const curNodesQueue = [];
    const len = parts.length;
    let partOffsets = null;
    for (let i = 0; i < len; i++) {
      const part = parts[i];
      const isLast = i === len - 1;
      const tempNodes = [];
      for (let j = 0, len2 = curNodes.length; j < len2; j++) {
        const node = curNodes[j];
        const nextNode = node.#children[part];
        if (nextNode) {
          nextNode.#params = node.#params;
          if (isLast) {
            if (nextNode.#children["*"])
              this.#pushHandlerSets(handlerSets, nextNode.#children["*"], method, node.#params);
            this.#pushHandlerSets(handlerSets, nextNode, method, node.#params);
          } else
            tempNodes.push(nextNode);
        }
        for (const child of node.#patterns) {
          const pattern = child.#pattern;
          const params = node.#params === emptyParams ? {} : { ...node.#params };
          if (typeof pattern === "string") {
            if (pattern === "*" || part.startsWith(pattern.slice(0, -1))) {
              this.#pushHandlerSets(handlerSets, child, method, node.#params);
              if (pattern === "*") {
                child.#params = params;
                tempNodes.push(child);
              }
            }
            continue;
          }
          const [, name, matcher] = pattern;
          if (!part && matcher === true)
            continue;
          if (matcher !== true) {
            if (!partOffsets) {
              partOffsets = [];
              let offset = path[0] === "/" ? 1 : 0;
              for (let p = 0; p < len; p++) {
                partOffsets[p] = offset;
                offset += parts[p].length + 1;
              }
            }
            const restPathString = path.slice(partOffsets[i]);
            const m = matcher.exec(restPathString);
            if (m) {
              if (!Object.hasOwn(params, name))
                params[name] = m[0];
              this.#pushHandlerSets(handlerSets, child, method, node.#params, params);
              if (m[0].length === restPathString.length && child.#children["*"])
                this.#pushHandlerSets(handlerSets, child.#children["*"], method, node.#params, params);
              for (const _ in child.#children) {
                child.#params = params;
                const componentCount = m[0].match(/\//g)?.length ?? 0;
                (curNodesQueue[componentCount] ||= []).push(child);
                break;
              }
              continue;
            }
          }
          if (matcher === true || matcher.test(part)) {
            if (!Object.hasOwn(params, name))
              params[name] = part;
            if (isLast) {
              this.#pushHandlerSets(handlerSets, child, method, params, node.#params);
              if (child.#children["*"])
                this.#pushHandlerSets(handlerSets, child.#children["*"], method, params, node.#params);
            } else {
              child.#params = params;
              tempNodes.push(child);
            }
          }
        }
      }
      const shifted = curNodesQueue.shift();
      curNodes = shifted ? tempNodes.concat(shifted) : tempNodes;
    }
    if (handlerSets[1])
      handlerSets.sort((a, b) => {
        return a.score - b.score;
      });
    return [handlerSets.map(({ handler, params }) => [handler, params])];
  }
}, "Node");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/router/trie-router/router.js
var TrieRouter = /* @__PURE__ */ __name(class {
  name = "TrieRouter";
  #node = new Node3();
  add(method, path, handler) {
    for (const result of checkOptionalParameter(path) || [path])
      this.#node.insert(method, result, handler);
  }
  match(method, path) {
    return this.#node.search(method, path);
  }
}, "TrieRouter");

// ../../node_modules/.pnpm/hono@4.13.24/node_modules/hono/dist/hono.js
var Hono3 = /* @__PURE__ */ __name(class extends Hono {
  /**
  * Creates an instance of the Hono class.
  *
  * @param options - Optional configuration options for the Hono instance.
  */
  constructor(options = {}) {
    super(options);
    this.router = options.router ?? new SmartRouter({ routers: [new RegExpRouter(), new TrieRouter()] });
  }
}, "Hono");

// src/clients/supabase.ts
var SupabaseProjectClient = class {
  url;
  key;
  name;
  constructor(config2) {
    this.name = config2.name;
    this.url = config2.url?.trim().replace(/\/+$/, "") || null;
    this.key = config2.serviceRoleKey?.trim() || null;
  }
  get isConfigured() {
    return Boolean(this.url && this.key);
  }
  headers(extra) {
    if (!this.key) {
      throw new Error(`${this.name} Supabase service-role credential is not configured.`);
    }
    return {
      apikey: this.key,
      Authorization: `Bearer ${this.key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...extra
    };
  }
  async select(table3, query = {}) {
    if (!this.url || !this.key)
      return [];
    const target = new URL(`${this.url}/rest/v1/${table3}`);
    for (const [k, v] of Object.entries(query)) {
      target.searchParams.set(k, v);
    }
    const res = await fetch(target.toString(), { headers: this.headers() });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} query ${table3} failed (${res.status}): ${text.slice(0, 180)}`);
    }
    return await res.json();
  }
  async insert(table3, payload) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/rest/v1/${table3}`, {
      method: "POST",
      headers: this.headers({ Prefer: "return=representation" }),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} insert ${table3} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return await res.json();
  }
  async update(table3, filters, patch) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/rest/v1/${table3}`);
    for (const [k, v] of Object.entries(filters)) {
      target.searchParams.set(k, v);
    }
    const res = await fetch(target.toString(), {
      method: "PATCH",
      headers: this.headers({ Prefer: "return=representation" }),
      body: JSON.stringify(patch)
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} update ${table3} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return await res.json();
  }
  async upsert(table3, payload, onConflict) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/rest/v1/${table3}`);
    if (onConflict) {
      target.searchParams.set("on_conflict", onConflict);
    }
    const res = await fetch(target.toString(), {
      method: "POST",
      headers: this.headers({ Prefer: "resolution=merge-duplicates,return=representation" }),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} upsert ${table3} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return await res.json();
  }
  async delete(table3, filters) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/rest/v1/${table3}`);
    for (const [k, v] of Object.entries(filters)) {
      target.searchParams.set(k, v);
    }
    const res = await fetch(target.toString(), {
      method: "DELETE",
      headers: this.headers()
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} delete ${table3} failed (${res.status}): ${text.slice(0, 200)}`);
    }
  }
  async inviteAuthUserByEmail(email, metadata, redirectTo) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/auth/v1/invite`);
    target.searchParams.set("redirect_to", redirectTo);
    const res = await fetch(target.toString(), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ email, data: metadata })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.id) {
      throw new Error(body.msg || body.message || body.error_description || `${this.name} Auth invitation failed (${res.status}).`);
    }
    return { id: body.id, email: body.email ?? email };
  }
  async pingAuth() {
    if (!this.url || !this.key) {
      return { configured: false, healthy: false, latencyMs: null, detail: "Missing project URL or service-role secret" };
    }
    const start = Date.now();
    try {
      const res = await fetch(`${this.url}/auth/v1/admin/users?page=1&per_page=1`, {
        method: "GET",
        headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, Accept: "application/json" }
      });
      return {
        configured: true,
        healthy: res.ok,
        latencyMs: Date.now() - start,
        detail: res.ok ? "Supabase Auth Admin API responding" : `Auth API HTTP ${res.status}`
      };
    } catch {
      return { configured: true, healthy: false, latencyMs: Date.now() - start, detail: "Auth API unreachable" };
    }
  }
  async getAuthUser(userId) {
    if (!this.url || !this.key)
      return null;
    try {
      const res = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "GET",
        headers: this.headers()
      });
      if (!res.ok)
        return null;
      const u = await res.json();
      return {
        id: String(u.id ?? userId),
        email: u.email ? String(u.email) : null,
        phone: u.phone ? String(u.phone) : null,
        created_at: u.created_at ? String(u.created_at) : null,
        email_confirmed_at: u.email_confirmed_at ? String(u.email_confirmed_at) : null,
        phone_confirmed_at: u.phone_confirmed_at ? String(u.phone_confirmed_at) : null,
        last_sign_in_at: u.last_sign_in_at ? String(u.last_sign_in_at) : null,
        banned_until: u.banned_until ? String(u.banned_until) : null
      };
    } catch {
      return null;
    }
  }
  async setAuthUserBan(userId, banDuration) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: "PUT",
      headers: this.headers(),
      body: JSON.stringify({ ban_duration: banDuration })
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} auth ban update failed (${res.status}): ${text.slice(0, 200)}`);
    }
    if (banDuration !== "none") {
      await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}/logout`, {
        method: "POST",
        headers: this.headers()
      }).catch(() => void 0);
    }
  }
  async deleteAuthUser(userId) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      headers: this.headers()
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text();
      throw new Error(`${this.name} auth user deletion failed (${res.status}): ${text.slice(0, 200)}`);
    }
  }
  async rpc(fnName, args = {}) {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/rest/v1/rpc/${fnName}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(args)
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} rpc ${fnName} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return await res.json();
  }
  async ping() {
    if (!this.url || !this.key) {
      return {
        configured: false,
        healthy: false,
        latencyMs: null,
        detail: "Missing project URL or service-role secret"
      };
    }
    const start = Date.now();
    try {
      const res = await fetch(`${this.url}/rest/v1/`, {
        method: "GET",
        headers: { apikey: this.key, Authorization: `Bearer ${this.key}` }
      });
      return {
        configured: true,
        healthy: res.ok,
        latencyMs: Date.now() - start,
        detail: res.ok ? "Connected" : `HTTP ${res.status}`
      };
    } catch {
      return {
        configured: true,
        healthy: false,
        latencyMs: Date.now() - start,
        detail: "Network unreachable"
      };
    }
  }
};
__name(SupabaseProjectClient, "SupabaseProjectClient");
function createProjectClients(env2) {
  return {
    admin: new SupabaseProjectClient({
      name: "admin",
      url: env2.ADMIN_SUPABASE_URL,
      serviceRoleKey: env2.ADMIN_SUPABASE_SERVICE_ROLE_KEY
    }),
    patient: new SupabaseProjectClient({
      name: "patient",
      url: env2.PATIENT_SUPABASE_URL,
      serviceRoleKey: env2.PATIENT_SUPABASE_SERVICE_ROLE_KEY
    }),
    doctor: new SupabaseProjectClient({
      name: "doctor",
      url: env2.DOCTOR_SUPABASE_URL,
      serviceRoleKey: env2.DOCTOR_SUPABASE_SERVICE_ROLE_KEY
    })
  };
}
__name(createProjectClients, "createProjectClients");
var REDACTED_KEYS = /* @__PURE__ */ new Set([
  "service_role_key",
  "serviceRoleKey",
  "access_token",
  "refresh_token",
  "password",
  "token_hash",
  "secret"
]);
function redactSensitiveValues(value) {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValues(item));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (REDACTED_KEYS.has(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveValues(v);
      }
    }
    return out;
  }
  return value;
}
__name(redactSensitiveValues, "redactSensitiveValues");

// ../../packages/admin-shared/src/index.ts
var ADMIN_ROLES = [
  { key: "owner_root", label: "Owner / Root Admin", privileged: true, summary: "Full platform governance and emergency break-glass authority" },
  { key: "security_admin", label: "Security Admin", privileged: true, summary: "Team invites, RBAC assignments, passkeys, sessions and audit review" },
  { key: "operations_admin", label: "Operations Admin", privileged: false, summary: "Live consultation queues, matching recovery and platform ops" },
  { key: "patient_support", label: "Patient Support", privileged: false, summary: "Patient account lookup, support tickets and read-only timeline review" },
  { key: "doctor_ops", label: "Doctor Operations", privileged: false, summary: "Doctor onboarding, credential verification, service areas and availability" },
  { key: "finance_admin", label: "Finance Admin", privileged: true, summary: "Wallets, recorded adjustments, payouts and cross-project reconciliation" },
  { key: "clinical_admin", label: "Clinical Admin", privileged: true, summary: "Authorized access to clinical notes, prescriptions and R2 document audit" },
  { key: "ai_admin", label: "AI Admin", privileged: true, summary: "CareCore AI prompt versions, model settings and safety monitoring" },
  { key: "moderator", label: "Moderator", privileged: false, summary: "Abuse reports, Q&A moderation, spam and Walk&Earn risk flags" },
  { key: "analyst", label: "Analyst", privileged: false, summary: "Read-only platform KPIs and redacted analytics exports" },
  { key: "infra_admin", label: "Infrastructure Admin", privileged: true, summary: "Supabase, Cloudflare Workers, R2 health and webhook integrations" }
];
var PERMISSION_CATALOG = [
  { key: "overview.view", module: "overview", description: "View global platform KPIs and live operational queues", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "patients.view", module: "patients", description: "Search patient directory and inspect account status", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "patients.suspend", module: "patients", description: "Suspend or reactivate patient accounts", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "patients.delete", module: "patients", description: "Approve and execute permanent patient account deletion", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "doctors.view", module: "doctors", description: "Inspect doctor directory, credentials and performance", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "doctors.verify", module: "doctors", description: "Verify or reject medical registration and onboarding", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "doctors.suspend", module: "doctors", description: "Suspend or reactivate doctor accounts", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "consultations.view", module: "consultations", description: "Monitor consultation requests, matching and call logs", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "consultations.intervene", module: "consultations", description: "Cancel pending requests, retry dispatch or escalate incidents", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "finance.view", module: "finance", description: "Inspect patient wallets, doctor ledger and revenue reconciliation", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "finance.payout_approve", module: "finance", description: "Approve external doctor UPI/bank or Walk&Earn payouts", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "finance.ledger_adjust", module: "finance", description: "Issue recorded wallet or ledger adjustment transactions", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "walk.view", module: "walk_earn", description: "Inspect Walk&Earn steps, coins and risk flags", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "walk.moderate", module: "walk_earn", description: "Clear or freeze suspicious Walk&Earn step records", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "walk.config_change", module: "walk_earn", description: "Modify reward rates, caps or pause Walk&Earn", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "records.view_restricted", module: "medical_records", description: "Unlock medical vault & Rx details with mandatory logged reason", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "records.export_sensitive", module: "medical_records", description: "Export authorized clinical records for legal/privacy compliance", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "ai.view", module: "carecore_ai", description: "Monitor CareCore AI traffic, latency and flagged triage logs", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "ai.config_change", module: "carecore_ai", description: "Update or rollback CareCore AI prompt versions and safety pause", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "comms.view", module: "communication", description: "View notification campaigns and user moderation reports", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "comms.send", module: "communication", description: "Preview and dispatch push/announcement campaigns", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "comms.moderate", module: "communication", description: "Action abuse reports, spam and account blocks", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "support.view", module: "support", description: "Inspect patient and doctor support tickets and context", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "support.respond", module: "support", description: "Assign, escalate and add staff notes on support tickets", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "analytics.view", module: "analytics", description: "Inspect cross-platform growth and revenue analytics", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "analytics.export", module: "analytics", description: "Export aggregate platform CSV/JSON reports", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "config.view", module: "app_config", description: "View remote app feature flags and compatibility rules", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "config.update", module: "app_config", description: "Toggle maintenance mode, banners and non-pricing feature flags", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "config.pricing_change", module: "app_config", description: "Update consultation pricing, platform fees or payout splits", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "infra.view", module: "infrastructure", description: "Monitor Supabase, Workers, R2 and webhook health", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "infra.toggle_service", module: "infrastructure", description: "Toggle or drain critical backend integrations", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "security.team_manage", module: "security", description: "Invite team accounts, manage roles/permissions and revoke sessions", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "security.approvals_review", module: "security", description: "Co-approve or reject privileged two-person requests", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "audit.view", module: "audit", description: "Inspect immutable platform and security audit logs", requiresTwoPersonApproval: false, requiresFreshMfa: false }
];
var ROLE_PERMISSION_MATRIX = {
  owner_root: PERMISSION_CATALOG.map((p) => p.key),
  security_admin: [
    "overview.view",
    "security.team_manage",
    "security.approvals_review",
    "audit.view",
    "patients.view",
    "doctors.view"
  ],
  operations_admin: [
    "overview.view",
    "patients.view",
    "doctors.view",
    "consultations.view",
    "consultations.intervene",
    "support.view",
    "support.respond",
    "config.view",
    "config.update",
    "audit.view"
  ],
  patient_support: [
    "overview.view",
    "patients.view",
    "consultations.view",
    "walk.view",
    "support.view",
    "support.respond"
  ],
  doctor_ops: [
    "overview.view",
    "doctors.view",
    "doctors.verify",
    "doctors.suspend",
    "consultations.view",
    "support.view"
  ],
  finance_admin: [
    "overview.view",
    "patients.view",
    "doctors.view",
    "finance.view",
    "finance.payout_approve",
    "finance.ledger_adjust",
    "walk.view",
    "analytics.view",
    "analytics.export",
    "security.approvals_review",
    "audit.view"
  ],
  clinical_admin: [
    "overview.view",
    "patients.view",
    "doctors.view",
    "consultations.view",
    "records.view_restricted",
    "records.export_sensitive",
    "audit.view"
  ],
  ai_admin: [
    "overview.view",
    "ai.view",
    "ai.config_change",
    "audit.view"
  ],
  moderator: [
    "overview.view",
    "comms.view",
    "comms.moderate",
    "walk.view",
    "walk.moderate"
  ],
  analyst: [
    "overview.view",
    "analytics.view",
    "analytics.export"
  ],
  infra_admin: [
    "overview.view",
    "infra.view",
    "infra.toggle_service",
    "audit.view"
  ]
};
function permissionMeta(key) {
  return PERMISSION_CATALOG.find((p) => p.key === key);
}
__name(permissionMeta, "permissionMeta");

// src/security/cloudflareAccess.ts
var jwksCache = null;
var JWKS_TTL_MS = 5 * 60 * 1e3;
function hasBiometricMfaEvidence(amr) {
  const methods = amr.map((method) => method.trim().toLowerCase());
  return methods.some((method) => ["face", "fpt", "iris", "retina", "vbm"].includes(method));
}
__name(hasBiometricMfaEvidence, "hasBiometricMfaEvidence");
async function createAccessSessionId(assertion, tokenId) {
  const providedId = tokenId?.trim();
  if (providedId)
    return providedId;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(assertion));
  const fingerprint = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `cf-jwt-sha256:${fingerprint}`;
}
__name(createAccessSessionId, "createAccessSessionId");
function base64UrlToUint8Array(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
__name(base64UrlToUint8Array, "base64UrlToUint8Array");
function decodeJwtPart(part) {
  const bytes = base64UrlToUint8Array(part);
  return JSON.parse(new TextDecoder().decode(bytes));
}
__name(decodeJwtPart, "decodeJwtPart");
async function fetchCloudflareAccessJwks(teamDomain) {
  const now = Date.now();
  if (jwksCache && now - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const res = await fetch(`https://${cleanDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" }
  });
  if (!res.ok) {
    throw new Error(`Unable to fetch Cloudflare Access JWKS (${res.status}).`);
  }
  const body = await res.json();
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache = { fetchedAt: now, keys };
  return keys;
}
__name(fetchCloudflareAccessJwks, "fetchCloudflareAccessJwks");
async function verifyCloudflareAccessAssertion(req, env2) {
  const isProd = (env2.ENVIRONMENT ?? "production").toLowerCase() === "production";
  const allowDevBypass = !isProd && env2.ALLOW_DEV_ACCESS_BYPASS === "true";
  const assertion = req.headers.get("Cf-Access-Jwt-Assertion")?.trim() ?? "";
  if (!assertion && allowDevBypass) {
    const devEmail = req.headers.get("X-Medlive-Dev-Admin-Email")?.trim().toLowerCase() ?? "";
    if (!devEmail || !devEmail.includes("@")) {
      throw new Error("Missing Cloudflare Access assertion header.");
    }
    return {
      email: devEmail,
      sub: `dev-${devEmail}`,
      accessSub: `dev-${devEmail}`,
      issuedAt: (/* @__PURE__ */ new Date()).toISOString(),
      expiresAt: new Date(Date.now() + 9e5).toISOString(),
      authMethod: "passkey_webauthn",
      mfaVerified: true,
      mfaAgeSeconds: 12,
      country: "IN",
      jwtId: "local-dev-assertion"
    };
  }
  const teamDomain = env2.CF_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = env2.CF_ACCESS_AUD?.trim();
  if (!teamDomain || !expectedAud) {
    throw new Error("Cloudflare Access verification is not configured on the Worker.");
  }
  if (!assertion) {
    throw new Error("Cloudflare Access token is required.");
  }
  const parts = assertion.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Malformed Cloudflare Access token.");
  }
  const header = decodeJwtPart(parts[0]);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported Cloudflare Access token algorithm.");
  }
  const payload = decodeJwtPart(parts[1]);
  const nowSec = Math.floor(Date.now() / 1e3);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("Cloudflare Access session has expired.");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 30) {
    throw new Error("Cloudflare Access token has an invalid issued-at time.");
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) {
    throw new Error("Cloudflare Access token is not valid yet.");
  }
  const audList = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === "string" ? [payload.aud] : [];
  if (!audList.includes(expectedAud)) {
    throw new Error("Cloudflare Access audience mismatch.");
  }
  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const expectedIssuer = `https://${cleanDomain}`;
  if (typeof payload.iss !== "string" || payload.iss.replace(/\/+$/, "") !== expectedIssuer) {
    throw new Error("Cloudflare Access issuer mismatch.");
  }
  const keys = await fetchCloudflareAccessJwks(cleanDomain);
  const matchingKey = keys.find((k) => k.kid === header.kid);
  if (!matchingKey) {
    throw new Error("Cloudflare Access signing key not found.");
  }
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    matchingKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signatureBytes = base64UrlToUint8Array(parts[2]);
  const validSig = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    signatureBytes,
    signingInput
  );
  if (!validSig) {
    throw new Error("Invalid Cloudflare Access token signature.");
  }
  const email = (payload.email ?? "").trim().toLowerCase();
  const accessSub = (payload.sub ?? "").trim();
  const jwtId = await createAccessSessionId(assertion, payload.jti);
  if (!email || !accessSub) {
    throw new Error("Cloudflare Access token is missing the verified email or subject.");
  }
  const amr = Array.isArray(payload.amr) ? payload.amr.map((v) => String(v).toLowerCase()) : [];
  const identityProviderUsedBiometrics = hasBiometricMfaEvidence(amr);
  const mfaEnforced = env2.CF_ACCESS_MFA_ENFORCED === "true";
  if (isProd && !mfaEnforced) {
    throw new Error("Cloudflare Access biometric-only MFA is not configured as required for this Worker.");
  }
  const mfaVerified = isProd ? mfaEnforced : mfaEnforced || identityProviderUsedBiometrics;
  const mfaAgeSeconds = Math.max(0, nowSec - payload.iat);
  const authMethod = identityProviderUsedBiometrics ? "identity_provider_biometric_mfa" : "cloudflare_access_biometric";
  return {
    email,
    sub: accessSub,
    accessSub,
    issuedAt: new Date(payload.iat * 1e3).toISOString(),
    expiresAt: new Date(payload.exp * 1e3).toISOString(),
    authMethod,
    mfaVerified,
    mfaAgeSeconds,
    country: payload.country ?? null,
    jwtId
  };
}
__name(verifyCloudflareAccessAssertion, "verifyCloudflareAccessAssertion");

// src/security/rbac.ts
var AuthorizationError = class extends Error {
  status;
  code;
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
};
__name(AuthorizationError, "AuthorizationError");
function resolveEffectivePermissions(roleKey, overrides, nowMs = Date.now()) {
  const base = new Set(ROLE_PERMISSION_MATRIX[roleKey] ?? []);
  for (const ov of overrides) {
    if (ov.expires_at && new Date(ov.expires_at).getTime() <= nowMs) {
      continue;
    }
    if (ov.effect === "allow") {
      base.add(ov.permission_key);
    } else if (ov.effect === "deny") {
      base.delete(ov.permission_key);
    }
  }
  return Array.from(base);
}
__name(resolveEffectivePermissions, "resolveEffectivePermissions");
async function recordAuditLog(clients, params) {
  if (!clients.admin.isConfigured)
    return;
  try {
    await clients.admin.insert("admin_audit_logs", {
      admin_user_id: params.admin?.id ?? null,
      admin_email: params.admin?.email ?? "unknown",
      admin_role: params.admin?.role_key ?? "unassigned",
      action: params.action,
      module_key: params.moduleKey,
      target_project: params.targetProject ?? "admin",
      target_id: params.targetId ?? null,
      previous_value: params.previousValue ?? null,
      new_value: params.newValue ?? null,
      reason: params.reason ?? null,
      approval_id: params.approvalId ?? null,
      ip_address: params.ipAddress ?? null,
      result: params.result,
      error_detail: params.errorDetail ?? null
    });
  } catch (err) {
    console.error("Failed to append admin audit log:", err);
  }
}
__name(recordAuditLog, "recordAuditLog");
async function authenticateAdminRequest(req, env2, clients, opts = {}) {
  const ipAddress = req.headers.get("CF-Connecting-IP") ?? req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? null;
  const isProd = (env2.ENVIRONMENT ?? "production").toLowerCase() === "production";
  const bearer = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  let claims;
  let authUserLastSignInAt = null;
  if (!bearer && !isProd && env2.ALLOW_DEV_ACCESS_BYPASS === "true") {
    const devEmail = req.headers.get("X-Medlive-Dev-Admin-Email")?.trim().toLowerCase() ?? "";
    if (!devEmail || !devEmail.includes("@")) {
      throw new AuthorizationError(401, "Sign in with your Medlive admin account.");
    }
    claims = {
      email: devEmail,
      sub: `dev-${devEmail}`,
      // Match verifyCloudflareAccessAssertion's explicitly local-only dev fixture.
      // This bypass is impossible in production because isProd must be false.
      accessSub: `dev-${devEmail}`,
      issuedAt: (/* @__PURE__ */ new Date()).toISOString(),
      expiresAt: new Date(Date.now() + 9e5).toISOString(),
      authMethod: "passkey_webauthn",
      mfaVerified: true,
      mfaAgeSeconds: 12,
      country: "IN",
      jwtId: "local-dev-assertion"
    };
  } else {
    let accessClaims = null;
    const accessAssertion = req.headers.get("Cf-Access-Jwt-Assertion")?.trim() ?? "";
    if (isProd || accessAssertion) {
      try {
        accessClaims = await verifyCloudflareAccessAssertion(req, env2);
      } catch {
        throw new AuthorizationError(401, "Cloudflare Access authentication or MFA verification failed. Sign in again.");
      }
    }
    if (!bearer)
      throw new AuthorizationError(401, "A valid Medlive admin session is required.");
    if (!env2.ADMIN_SUPABASE_URL || !env2.ADMIN_SUPABASE_SERVICE_ROLE_KEY) {
      throw new AuthorizationError(503, "Medlive Admin authentication is not configured.");
    }
    const userResponse = await fetch(`${env2.ADMIN_SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/user`, {
      headers: {
        apikey: env2.ADMIN_SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${bearer}`,
        Accept: "application/json"
      }
    });
    if (!userResponse.ok) {
      throw new AuthorizationError(401, "Your Medlive session is invalid or expired. Sign in again.");
    }
    const authUser = await userResponse.json();
    authUserLastSignInAt = authUser.last_sign_in_at ?? null;
    const email = (authUser.email ?? "").trim().toLowerCase();
    if (!authUser.id || !email) {
      throw new AuthorizationError(401, "The authenticated account does not have a verified email.");
    }
    const cloudflareIdentityEmail = (env2.CF_ACCESS_IDENTITY_EMAIL ?? "").trim().toLowerCase();
    const medliveAdminIdentityEmail = (env2.ADMIN_IDENTITY_EMAIL ?? "").trim().toLowerCase();
    const explicitlyMappedIdentity = Boolean(cloudflareIdentityEmail && medliveAdminIdentityEmail) && accessClaims?.email === cloudflareIdentityEmail && email === medliveAdminIdentityEmail;
    if (accessClaims && accessClaims.email !== email && !explicitlyMappedIdentity) {
      throw new AuthorizationError(403, "Your Cloudflare Access identity does not match your Medlive admin account.");
    }
    claims = accessClaims ? { ...accessClaims, email, sub: authUser.id } : {
      email,
      sub: authUser.id,
      accessSub: "",
      issuedAt: "",
      expiresAt: "",
      authMethod: "email_password",
      mfaVerified: false,
      mfaAgeSeconds: null,
      country: req.headers.get("CF-IPCountry") ?? null,
      jwtId: null
    };
  }
  if (!clients.admin.isConfigured) {
    if (!isProd && env2.ALLOW_DEV_ACCESS_BYPASS === "true") {
      const roleKey = "owner_root";
      const demoAdmin = {
        id: "00000000-0000-0000-0000-000000000001",
        email: claims.email,
        full_name: "Medlive Owner (Local Dev)",
        role_key: roleKey,
        status: "active",
        passkey_enrolled: false,
        mfa_enforced: false,
        access_expires_at: null,
        session_revoked_at: null,
        last_login_at: (/* @__PURE__ */ new Date()).toISOString(),
        last_mfa_at: null,
        created_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      return {
        env: env2,
        clients,
        claims,
        ipAddress,
        identity: {
          admin: demoAdmin,
          effectivePermissions: [...ROLE_PERMISSION_MATRIX[roleKey]],
          cfAccess: {
            authenticated: true,
            email: claims.email,
            authMethod: claims.authMethod,
            mfaVerified: claims.mfaVerified,
            mfaAgeSeconds: claims.mfaAgeSeconds,
            country: claims.country
          },
          pendingApprovalsCount: 0
        }
      };
    }
    throw new AuthorizationError(503, "Admin Control Plane database is not configured.");
  }
  const users = await clients.admin.select("admin_users", {
    email: `eq.${claims.email}`,
    limit: "1"
  });
  const admin = users[0];
  if (!admin) {
    await recordAuditLog(clients, {
      admin: { id: null, email: claims.email, role_key: "uninvited" },
      action: "admin.login_denied_uninvited",
      moduleKey: "security",
      targetProject: "admin",
      targetId: claims.email,
      ipAddress,
      result: "denied",
      errorDetail: "Email is not present in invited admin_users directory"
    });
    throw new AuthorizationError(403, "This email is not registered as a Medlive administrator.");
  }
  if (admin.status !== "active") {
    if (admin.status === "invited" && opts.allowInvitedUser) {
      return {
        env: env2,
        clients,
        claims,
        ipAddress,
        identity: {
          admin,
          effectivePermissions: [],
          cfAccess: {
            authenticated: true,
            email: claims.email,
            authMethod: claims.authMethod,
            mfaVerified: claims.mfaVerified,
            mfaAgeSeconds: claims.mfaAgeSeconds,
            country: claims.country
          },
          pendingApprovalsCount: 0
        }
      };
    }
    if (admin.status === "invited") {
      throw new AuthorizationError(
        403,
        "Administrator invitation is pending acceptance.",
        "INVITATION_PENDING"
      );
    }
    throw new AuthorizationError(403, `Administrator account status is '${admin.status}'.`);
  }
  const nowMs = Date.now();
  if (admin.access_expires_at && new Date(admin.access_expires_at).getTime() <= nowMs) {
    throw new AuthorizationError(403, "Temporary administrator access has expired.");
  }
  if (isProd) {
    if (!claims.mfaVerified || !claims.jwtId || !claims.accessSub || !claims.issuedAt || !claims.expiresAt) {
      throw new AuthorizationError(401, "A fresh Cloudflare biometric session is required. Sign in again.");
    }
    if (admin.cf_access_sub && admin.cf_access_sub !== claims.accessSub) {
      throw new AuthorizationError(403, "This Cloudflare identity is not bound to the assigned Medlive staff account.");
    }
    const revokedAtMs = admin.session_revoked_at ? new Date(admin.session_revoked_at).getTime() : null;
    if (revokedAtMs !== null) {
      const passwordSignInMs = authUserLastSignInAt ? new Date(authUserLastSignInAt).getTime() : 0;
      const biometricSignInMs = new Date(claims.issuedAt).getTime();
      if (!Number.isFinite(passwordSignInMs) || passwordSignInMs <= revokedAtMs || biometricSignInMs <= revokedAtMs) {
        throw new AuthorizationError(401, "All previous sessions were revoked. Sign in again with your Medlive password and biometric verification.");
      }
    }
    let newSessionRegistered = false;
    const existingSessions = await clients.admin.select("admin_sessions", {
      cf_access_jwt_id: `eq.${claims.jwtId}`,
      select: "id,expires_at,revoked_at",
      limit: "1"
    });
    const activeSession = existingSessions[0];
    if (activeSession) {
      if (activeSession.revoked_at) {
        throw new AuthorizationError(401, "This administrator device session has been revoked. Sign in again.");
      }
      if (new Date(activeSession.expires_at).getTime() <= nowMs) {
        throw new AuthorizationError(401, "This administrator device session has expired. Sign in again.");
      }
    } else {
      const sessionRecord = {
        admin_user_id: admin.id,
        cf_access_jwt_id: claims.jwtId,
        device_label: (req.headers.get("User-Agent") ?? "Unknown browser/device").slice(0, 240),
        auth_method: claims.authMethod,
        ip_address: ipAddress,
        mfa_verified_at: claims.issuedAt,
        expires_at: claims.expiresAt
      };
      try {
        await clients.admin.insert("admin_sessions", sessionRecord);
        newSessionRegistered = true;
      } catch {
        const racedSession = await clients.admin.select(
          "admin_sessions",
          { cf_access_jwt_id: `eq.${claims.jwtId}`, select: "id,expires_at,revoked_at", limit: "1" }
        );
        if (!racedSession[0] || racedSession[0].revoked_at || new Date(racedSession[0].expires_at).getTime() <= nowMs) {
          throw new AuthorizationError(401, "The administrator device session could not be registered. Sign in again.");
        }
      }
    }
    if (newSessionRegistered || !admin.cf_access_sub || !admin.passkey_enrolled || !admin.last_mfa_at) {
      await clients.admin.update("admin_users", { id: `eq.${admin.id}` }, {
        cf_access_sub: admin.cf_access_sub ?? claims.accessSub,
        passkey_enrolled: true,
        last_mfa_at: claims.issuedAt,
        last_login_at: authUserLastSignInAt ?? new Date(nowMs).toISOString()
      });
    }
  }
  const [overrides, pendingApprovals] = await Promise.all([
    clients.admin.select("admin_user_permission_overrides", {
      admin_user_id: `eq.${admin.id}`,
      select: "permission_key,effect,expires_at"
    }),
    clients.admin.select("admin_approval_requests", {
      status: "eq.pending",
      select: "id",
      limit: "50"
    })
  ]);
  const effectivePermissions = resolveEffectivePermissions(admin.role_key, overrides, nowMs);
  return {
    env: env2,
    clients,
    claims,
    ipAddress,
    identity: {
      admin,
      effectivePermissions,
      cfAccess: {
        authenticated: true,
        email: claims.email,
        authMethod: claims.authMethod,
        mfaVerified: claims.mfaVerified,
        mfaAgeSeconds: claims.mfaAgeSeconds,
        country: claims.country
      },
      pendingApprovalsCount: pendingApprovals.length
    }
  };
}
__name(authenticateAdminRequest, "authenticateAdminRequest");
async function enforcePermission(ctx, permission2, opts) {
  const allowed = ctx.identity.effectivePermissions.includes(permission2);
  const meta = permissionMeta(permission2);
  if (!allowed) {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: opts?.action ?? `access_denied.${permission2}`,
      moduleKey: opts?.moduleKey ?? meta?.module ?? "security",
      targetProject: opts?.targetProject ?? "admin",
      targetId: opts?.targetId ?? null,
      ipAddress: ctx.ipAddress,
      result: "denied",
      errorDetail: `Missing permission '${permission2}' for role '${ctx.identity.admin.role_key}'`
    });
    throw new AuthorizationError(403, `Permission denied: requires '${permission2}'.`);
  }
  if (meta?.requiresFreshMfa) {
    const mfaAge = ctx.claims.mfaAgeSeconds;
    if (!ctx.claims.mfaVerified || mfaAge !== null && mfaAge > 900) {
      await recordAuditLog(ctx.clients, {
        admin: ctx.identity.admin,
        action: opts?.action ?? `mfa_stepup_required.${permission2}`,
        moduleKey: opts?.moduleKey ?? meta.module,
        targetProject: opts?.targetProject ?? "admin",
        targetId: opts?.targetId ?? null,
        ipAddress: ctx.ipAddress,
        result: "denied",
        errorDetail: "Fresh passkey / MFA reauthentication required (session older than 15 minutes)"
      });
      throw new AuthorizationError(
        428,
        "Fresh passkey / MFA verification is required before performing this privileged action."
      );
    }
  }
}
__name(enforcePermission, "enforcePermission");
function assertCanDecideApproval(approval, deciderAdminId) {
  if (approval.status !== "pending") {
    throw new AuthorizationError(409, `Approval request is already '${approval.status}'.`);
  }
  if (approval.requested_by === deciderAdminId) {
    throw new AuthorizationError(
      403,
      "Two-person approval rule: the requesting administrator cannot approve their own high-risk action."
    );
  }
}
__name(assertCanDecideApproval, "assertCanDecideApproval");
async function createApprovalRequest(ctx, params) {
  if (!params.reason || params.reason.trim().length < 5) {
    throw new AuthorizationError(400, "A clear operational reason (at least 5 characters) is required.");
  }
  const inserted = await ctx.clients.admin.insert("admin_approval_requests", {
    action_key: params.actionKey,
    target_project: params.targetProject,
    target_id: params.targetId,
    summary: params.summary,
    reason: params.reason.trim(),
    payload: params.payload,
    previous_state: params.previousState ?? null,
    requested_by: ctx.identity.admin.id,
    status: "pending"
  });
  const row = inserted[0];
  if (!row) {
    throw new Error("Failed to enqueue two-person approval request.");
  }
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `${params.actionKey}.requested`,
    moduleKey: params.moduleKey,
    targetProject: params.targetProject,
    targetId: params.targetId,
    previousValue: params.previousState ?? null,
    newValue: params.payload,
    reason: params.reason.trim(),
    approvalId: row.id,
    ipAddress: ctx.ipAddress,
    result: "queued_approval"
  });
  return row;
}
__name(createApprovalRequest, "createApprovalRequest");

// src/routes/overviewAndSearch.ts
var overviewRoutes = new Hono3();
overviewRoutes.get("/me", async (c) => {
  const ctx = c.get("adminCtx");
  return c.json(ctx.identity);
});
overviewRoutes.get("/overview", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "overview.view", { action: "overview.view", moduleKey: "overview" });
  const { patient, doctor, admin } = ctx.clients;
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1e3;
  const trendWindowStart = new Date(now);
  trendWindowStart.setUTCHours(0, 0, 0, 0);
  trendWindowStart.setUTCDate(trendWindowStart.getUTCDate() - 13);
  const [
    patientProfiles,
    walkBalances,
    aiLogs,
    doctorProfiles,
    consultations,
    completedConsultationsInWindow,
    activeCalls,
    wallets,
    doctorLedger,
    doctorWithdrawals,
    walkWithdrawals,
    incidents,
    pendingApprovals
  ] = await Promise.all([
    patient.select("patient_profiles", { select: "id,created_at", order: "created_at.desc", limit: "1000" }),
    patient.select("patient_walk_balances", { select: "coin_balance,lifetime_coins_earned", limit: "1000" }).catch(() => []),
    patient.select("carecore_ai_logs", { select: "id,created_at,urgency_level", limit: "500" }).catch(() => []),
    doctor.select("doctor_profiles", { select: "id,verification_status,is_accepting_requests,is_online", limit: "1000" }),
    doctor.select("consultation_requests", {
      select: "id,patient_id,status,payment_status,patient_price_paise,platform_fee_paise,request_type,specialty,created_at",
      order: "created_at.desc",
      limit: "1000"
    }),
    doctor.select("consultation_requests", {
      status: "eq.completed",
      completed_at: `gte.${trendWindowStart.toISOString()}`,
      select: "id,completed_at,patient_price_paise,platform_fee_paise",
      order: "completed_at.desc",
      limit: "1000"
    }).catch(() => []),
    doctor.select("audio_call_sessions", {
      select: "id,consultation_id,status,started_at",
      order: "created_at.desc",
      limit: "100"
    }).catch(() => []),
    doctor.select("patient_wallets", { select: "balance_paise", limit: "1000" }).catch(() => []),
    doctor.select("doctor_ledger_entries", { select: "entry_type,amount_paise", limit: "1000" }).catch(() => []),
    doctor.select("doctor_withdrawal_requests", { select: "id,status,amount_paise", limit: "200" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { select: "id,status,coins_spent", limit: "200" }).catch(() => []),
    admin.select("admin_incidents", {
      status: "eq.open",
      order: "created_at.desc",
      limit: "20"
    }).catch(() => []),
    admin.select("admin_approval_requests", { status: "eq.pending", select: "id", limit: "100" }).catch(() => [])
  ]);
  const trendByDate = /* @__PURE__ */ new Map();
  for (let offset = 13; offset >= 0; offset -= 1) {
    const date = new Date(now - offset * dayMs).toISOString().slice(0, 10);
    trendByDate.set(date, {
      date,
      patientRegistrations: 0,
      consultationRequests: 0,
      completedConsultations: 0,
      revenuePaise: 0,
      gtvPaise: 0
    });
  }
  for (const patient2 of patientProfiles) {
    const date = String(patient2.created_at ?? "").slice(0, 10);
    const point = trendByDate.get(date);
    if (point)
      point.patientRegistrations += 1;
  }
  for (const consultation of consultations) {
    const requestDate = String(consultation.created_at ?? "").slice(0, 10);
    const requestPoint = trendByDate.get(requestDate);
    if (requestPoint)
      requestPoint.consultationRequests += 1;
  }
  for (const consultation of completedConsultationsInWindow) {
    const completedDate = String(consultation.completed_at ?? "").slice(0, 10);
    const completedPoint = trendByDate.get(completedDate);
    if (!completedPoint)
      continue;
    completedPoint.completedConsultations += 1;
    completedPoint.revenuePaise += Number(consultation.platform_fee_paise ?? 0);
    completedPoint.gtvPaise += Number(consultation.patient_price_paise ?? 0);
  }
  const dailyTrends = Array.from(trendByDate.values());
  const countDistribution = /* @__PURE__ */ __name((values, fallback = "unknown") => {
    const counts = /* @__PURE__ */ new Map();
    for (const raw2 of values) {
      const label = String(raw2 ?? "").trim() || fallback;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  }, "countDistribution");
  const doctorVerificationDistribution = countDistribution(
    doctorProfiles.map((doctor2) => doctor2.verification_status)
  );
  const consultationStatusDistribution = countDistribution(
    consultations.map((consultation) => consultation.status)
  );
  const paymentStatusDistribution = countDistribution(
    consultations.map((consultation) => consultation.payment_status)
  );
  const activeTodayPatients = new Set(
    consultations.filter((x) => {
      const createdAt = new Date(x.created_at).getTime();
      return Number.isFinite(createdAt) && now - createdAt <= dayMs;
    }).map((x) => x.patient_id).filter(Boolean)
  ).size;
  const onlineDoctorIds = new Set(doctorProfiles.filter((d) => d.is_online).map((d) => d.id));
  const verifiedDoctors = doctorProfiles.filter((d) => d.verification_status === "verified").length;
  const pendingDoctors = doctorProfiles.filter((d) => d.verification_status === "pending" || d.verification_status === "under_review").length;
  const rejectedDoctors = doctorProfiles.filter((d) => d.verification_status === "rejected").length;
  const totalPatientWalletPaise = wallets.reduce((acc, w) => acc + Number(w.balance_paise ?? 0), 0);
  const completedConsults = consultations.filter((c2) => c2.status === "completed");
  const totalRevenuePaise = completedConsults.reduce((acc, c2) => acc + Number(c2.platform_fee_paise ?? 0), 0);
  const grossConsultationPaise = completedConsults.reduce((acc, c2) => acc + Number(c2.patient_price_paise ?? 0), 0);
  const doctorEarnedPaise = doctorLedger.filter((l) => l.amount_paise > 0).reduce((a, b) => a + b.amount_paise, 0);
  const doctorPaidOutPaise = doctorLedger.filter((l) => l.amount_paise < 0).reduce((a, b) => a + Math.abs(b.amount_paise), 0);
  const coinsIssued = walkBalances.reduce((a, w) => a + Number(w.lifetime_coins_earned ?? 0), 0);
  const coinsBalance = walkBalances.reduce((a, w) => a + Number(w.coin_balance ?? 0), 0);
  return c.json({
    dataSources: {
      adminConfigured: admin.isConfigured,
      patientConfigured: patient.isConfigured,
      doctorConfigured: doctor.isConfigured
    },
    stats: {
      totalPatients: patientProfiles.length,
      dailyActiveEstimate: activeTodayPatients + walkBalances.length,
      totalDoctors: doctorProfiles.length,
      verifiedDoctors,
      pendingDoctors,
      rejectedDoctors,
      onlineDoctors: onlineDoctorIds.size,
      offlineDoctors: Math.max(0, doctorProfiles.length - onlineDoctorIds.size),
      consultationsRequested: consultations.length,
      consultationsAccepted: consultations.filter((c2) => c2.status === "accepted" || c2.status === "in_progress").length,
      consultationsCompleted: completedConsults.length,
      consultationsCancelled: consultations.filter((c2) => c2.status === "cancelled").length,
      consultationsExpired: consultations.filter((c2) => c2.status === "expired").length,
      activeAudioCalls: activeCalls.filter((call) => ["ringing", "connecting", "connected", "reconnecting"].includes(call.status)).length,
      successfulPayments: consultations.filter((c2) => c2.payment_status === "paid").length,
      failedOrRefundedPayments: consultations.filter((c2) => c2.payment_status === "refunded" || c2.payment_status === "failed").length,
      patientWalletLiabilityPaise: totalPatientWalletPaise,
      doctorAvailableEarningsPaise: Math.max(0, doctorEarnedPaise - doctorPaidOutPaise),
      pendingDoctorWithdrawalsCount: doctorWithdrawals.filter((w) => w.status === "pending" || w.status === "under_review").length,
      pendingWalkWithdrawalsCount: walkWithdrawals.filter((w) => w.status === "pending_review").length,
      totalPlatformRevenuePaise: totalRevenuePaise,
      grossTransactionVolumePaise: grossConsultationPaise,
      walkCoinsIssued: coinsIssued,
      walkCoinsRedeemed: Math.max(0, coinsIssued - coinsBalance),
      carecoreAiRequests: aiLogs.length,
      carecoreUrgentAlerts: aiLogs.filter((l) => l.urgency_level === "urgent").length,
      pendingApprovalsCount: pendingApprovals.length
    },
    trends: {
      windowDays: 14,
      sourceSampleLimits: { patientProfiles: 1e3, consultations: 1e3, completedConsultations: 1e3 },
      daily: dailyTrends
    },
    distributions: {
      doctorVerification: doctorVerificationDistribution,
      consultationStatus: consultationStatusDistribution,
      paymentStatus: paymentStatusDistribution
    },
    queues: {
      activeConsultations: consultations.filter((c2) => ["pending", "offered", "accepted", "in_progress"].includes(c2.status)).slice(0, 12),
      activeCalls: activeCalls.slice(0, 10),
      openIncidents: incidents
    }
  });
});
overviewRoutes.get("/search", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "overview.view", { action: "global.search", moduleKey: "overview" });
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) {
    return c.json({ patients: [], doctors: [], consultations: [], transactions: [], tickets: [] });
  }
  const ilike = `ilike.*${q.replace(/[*(),]/g, "")}*`;
  const { patient, doctor } = ctx.clients;
  const canPatients = ctx.identity.effectivePermissions.includes("patients.view");
  const canDoctors = ctx.identity.effectivePermissions.includes("doctors.view");
  const canConsults = ctx.identity.effectivePermissions.includes("consultations.view");
  const canFinance = ctx.identity.effectivePermissions.includes("finance.view");
  const canSupport = ctx.identity.effectivePermissions.includes("support.view");
  const [patients, doctors, consultations, walletTxs, supportTickets] = await Promise.all([
    canPatients ? patient.select("patient_profiles", { or: `(full_name.${ilike},phone.${ilike},locality.${ilike})`, select: "id,full_name,phone,locality,created_at", limit: "8" }).catch(() => []) : Promise.resolve([]),
    canDoctors ? doctor.select("doctor_profiles", { or: `(full_name.${ilike},registration_number.${ilike})`, select: "id,full_name,verification_status,registration_number", limit: "8" }).catch(() => []) : Promise.resolve([]),
    canConsults ? doctor.select("consultation_requests", { or: `(specialty.${ilike},symptoms_summary.${ilike})`, select: "id,specialty,status,request_type,created_at", limit: "8" }).catch(() => []) : Promise.resolve([]),
    canFinance ? doctor.select("patient_wallet_transactions", { description: ilike, select: "id,patient_id,entry_type,amount_paise,description,created_at", limit: "8" }).catch(() => []) : Promise.resolve([]),
    canSupport ? patient.select("support_requests", { subject: ilike, select: "id,subject,category,status,created_at", limit: "8" }).catch(() => []) : Promise.resolve([])
  ]);
  return c.json({ patients, doctors, consultations, transactions: walletTxs, tickets: supportTickets });
});

// src/clients/fcm.ts
var cachedToken = null;
function base64UrlEncode(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
__name(base64UrlEncode, "base64UrlEncode");
function pemToArrayBuffer(pem) {
  const normalized = pem.replace(/\\n/g, "\n").replace(/-----BEGIN PRIVATE KEY-----/g, "").replace(/-----END PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}
__name(pemToArrayBuffer, "pemToArrayBuffer");
function parseServiceAccount(raw2) {
  if (!raw2 || !raw2.trim())
    return null;
  try {
    const parsed = JSON.parse(raw2);
    if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
__name(parseServiceAccount, "parseServiceAccount");
async function getOAuthAccessToken(sa) {
  const nowMs = Date.now();
  if (cachedToken && cachedToken.projectId === sa.project_id && cachedToken.expiresAtMs > nowMs + 6e4) {
    return cachedToken.token;
  }
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const nowSec = Math.floor(nowMs / 1e3);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: tokenUri,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      iat: nowSec,
      exp: nowSec + 3600
    })
  );
  const unsigned = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned)
  );
  const assertion = `${unsigned}.${base64UrlEncode(new Uint8Array(signature))}`;
  const tokenRes = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    }).toString()
  });
  if (!tokenRes.ok) {
    throw new Error(`FCM OAuth token exchange failed (${tokenRes.status}).`);
  }
  const json = await tokenRes.json();
  if (!json.access_token) {
    throw new Error("FCM OAuth exchange returned no access token.");
  }
  cachedToken = {
    token: json.access_token,
    projectId: sa.project_id,
    expiresAtMs: nowMs + Math.max(300, Number(json.expires_in ?? 3600)) * 1e3
  };
  return json.access_token;
}
__name(getOAuthAccessToken, "getOAuthAccessToken");
async function sendAdminFcmPush(env2, clients, input) {
  const sa = parseServiceAccount(env2.FCM_SERVICE_ACCOUNT_JSON);
  if (!sa || !clients.doctor.isConfigured) {
    return { configured: Boolean(sa), targets: 0, sent: 0, failed: 0 };
  }
  const query = {
    select: "fcm_token",
    limit: "1000"
  };
  if (input.appTarget !== "all") {
    query.app_target = `eq.${input.appTarget}`;
  }
  if (!input.broadcast) {
    const cleanIds = Array.from(
      new Set((input.userIds ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id)))
    );
    if (cleanIds.length === 0) {
      return { configured: true, targets: 0, sent: 0, failed: 0 };
    }
    query.user_id = `in.(${cleanIds.join(",")})`;
  }
  const rows = await clients.doctor.select("device_push_tokens", query).catch(() => []);
  const tokens = Array.from(new Set(rows.map((r) => r.fcm_token).filter(Boolean)));
  if (tokens.length === 0) {
    return { configured: true, targets: 0, sent: 0, failed: 0 };
  }
  const accessToken = await getOAuthAccessToken(sa);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const channel2 = input.channel || (input.notificationType === "emergency_broadcast" ? "medlive_calls" : "medlive_updates");
  const stringData = {
    notification_type: input.notificationType,
    channel: channel2,
    title: input.title.slice(0, 140),
    body: input.body.slice(0, 500),
    sent_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  if (input.data) {
    for (const [k, v] of Object.entries(input.data)) {
      if (v)
        stringData[k] = String(v).slice(0, 500);
    }
  }
  let sent = 0;
  let failed = 0;
  const chunkSize = 15;
  for (let i = 0; i < tokens.length; i += chunkSize) {
    const chunk = tokens.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (fcmToken) => {
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              message: {
                token: fcmToken,
                data: stringData,
                android: {
                  priority: "HIGH",
                  ttl: channel2 === "medlive_calls" ? "300s" : "86400s"
                }
              }
            })
          });
          if (res.ok) {
            sent += 1;
            return;
          }
          failed += 1;
          const errText = await res.text().catch(() => "");
          if (res.status === 404 || errText.includes("UNREGISTERED") || errText.includes("Requested entity was not found") || errText.includes("registration-token-not-registered")) {
            await clients.doctor.delete("device_push_tokens", { fcm_token: `eq.${fcmToken}` }).catch(() => void 0);
          }
        } catch {
          failed += 1;
        }
      })
    );
  }
  return { configured: true, targets: tokens.length, sent, failed };
}
__name(sendAdminFcmPush, "sendAdminFcmPush");

// src/routes/patientsAndDoctors.ts
var patientRoutes = new Hono3();
patientRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "patients.view", { action: "patients.list", moduleKey: "patients" });
  const q = (c.req.query("q") ?? "").trim();
  const locality = (c.req.query("locality") ?? "").trim();
  const language = (c.req.query("language") ?? "").trim();
  const statusFilter = (c.req.query("status") ?? "all").trim();
  const query = {
    select: "id,full_name,phone,date_of_birth,locality,preferred_language,created_at,updated_at",
    order: "created_at.desc",
    limit: "150"
  };
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    query.or = `(full_name.ilike.*${clean}*,phone.ilike.*${clean}*,locality.ilike.*${clean}*)`;
  }
  if (locality) {
    query.locality = `ilike.*${locality.replace(/[*(),]/g, "")}*`;
  }
  if (language && language !== "all") {
    query.preferred_language = `eq.${language}`;
  }
  const [rows, restrictions] = await Promise.all([
    ctx.clients.patient.select("patient_profiles", query).catch(() => []),
    ctx.clients.admin.select("admin_account_restrictions", {
      target_project: "eq.patient",
      limit: "500"
    }).catch(() => [])
  ]);
  const restrictionMap = new Map(restrictions.map((r) => [r.user_id, r]));
  const enriched = rows.map((p) => {
    const restr = restrictionMap.get(p.id);
    return {
      ...p,
      account_status: restr?.status ?? "active",
      restriction_reason: restr?.reason ?? null
    };
  }).filter((p) => statusFilter === "all" || p.account_status === statusFilter);
  return c.json({ patients: enriched });
});
patientRoutes.post("/bulk-action", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "patients.suspend", {
    action: "patients.bulk_status",
    moduleKey: "patients",
    targetProject: "patient"
  });
  const body = await c.req.json().catch(() => ({}));
  const ids = Array.isArray(body.patient_ids) ? body.patient_ids.filter(Boolean).slice(0, 50) : [];
  const action = body.action;
  const reason = (body.reason ?? "").trim();
  if (ids.length === 0 || !action || !["suspend", "restrict", "reactivate"].includes(action)) {
    return c.json({ error: "patient_ids array and valid action ('suspend', 'restrict', 'reactivate') are required." }, 400);
  }
  if (reason.length < 5) {
    return c.json({ error: "Operational reason (>= 5 chars) is required for bulk actions." }, 400);
  }
  const nextStatus = action === "suspend" ? "suspended" : action === "restrict" ? "restricted" : "active";
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await Promise.all(
    ids.map(async (pid2) => {
      if (nextStatus === "suspended" || nextStatus === "active") {
        await ctx.clients.patient.setAuthUserBan(pid2, nextStatus === "suspended" ? "876000h" : "none");
      }
      await ctx.clients.admin.upsert(
        "admin_account_restrictions",
        {
          target_project: "patient",
          user_id: pid2,
          status: nextStatus,
          reason,
          updated_by: ctx.identity.admin.id,
          updated_at: nowIso
        },
        "target_project,user_id"
      );
      await recordAuditLog(ctx.clients, {
        admin: ctx.identity.admin,
        action: `patient.bulk_${action}`,
        moduleKey: "patients",
        targetProject: "patient",
        targetId: pid2,
        newValue: { account_status: nextStatus },
        reason,
        ipAddress: ctx.ipAddress,
        result: "success"
      });
    })
  );
  return c.json({ ok: true, count: ids.length, status: nextStatus });
});
patientRoutes.get("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  await enforcePermission(ctx, "patients.view", {
    action: "patients.detail_view",
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId
  });
  const { patient, doctor, admin } = ctx.clients;
  const pidEq = `eq.${patientId}`;
  const includeRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();
  let records = [];
  let prescriptions = [];
  if (includeRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "patients.records_unlock",
      moduleKey: "medical_records",
      targetProject: "patient",
      targetId: patientId
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical/support reason (>= 5 chars) is required to unlock medical records and prescriptions." }, 400);
    }
    [records, prescriptions] = await Promise.all([
      patient.select("patient_health_records", {
        patient_id: pidEq,
        select: "id,title,record_type,file_name,mime_type,storage_path,created_at",
        order: "created_at.desc",
        limit: "150"
      }).catch(() => []),
      doctor.select("prescriptions", {
        patient_id: pidEq,
        order: "created_at.desc",
        limit: "150"
      }).catch(() => [])
    ]);
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "patients.medical_records_viewed",
      moduleKey: "medical_records",
      targetProject: "patient",
      targetId: patientId,
      reason,
      ipAddress: ctx.ipAddress,
      result: "success"
    });
  }
  const [
    authUser,
    profiles,
    consultations,
    walletRows,
    walletTxs,
    walkBalance,
    walkLogs,
    walkWithdrawals,
    aiLogs,
    supportTickets,
    consents,
    favorites,
    locationLogs,
    restrictions,
    auditLogs
  ] = await Promise.all([
    patient.getAuthUser(patientId).catch(() => null),
    patient.select("patient_profiles", { id: pidEq, limit: "1" }),
    doctor.select("consultation_requests", { patient_id: pidEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    doctor.select("patient_wallets", { patient_id: pidEq, limit: "1" }).catch(() => []),
    doctor.select("patient_wallet_transactions", { patient_id: pidEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    patient.select("patient_walk_balances", { patient_id: pidEq, limit: "1" }).catch(() => []),
    patient.select("patient_walk_daily_logs", { patient_id: pidEq, order: "activity_date.desc", limit: "120" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { patient_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("carecore_ai_logs", { patient_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("support_requests", { user_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("patient_consent_events", { patient_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("patient_favorite_doctors", { patient_id: pidEq, limit: "50" }).catch(() => []),
    doctor.select("consultation_location_logs", { participant_id: pidEq, order: "captured_at.desc", limit: "100" }).catch(() => []),
    admin.select("admin_account_restrictions", { target_project: "eq.patient", user_id: pidEq, limit: "1" }).catch(() => []),
    admin.select("admin_audit_logs", { target_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => [])
  ]);
  return c.json({
    authUser,
    profile: profiles[0] ?? null,
    restriction: restrictions[0] ?? { status: "active", reason: null },
    consultations,
    prescriptions,
    wallet: walletRows[0] ?? null,
    walletTransactions: walletTxs,
    walkEarn: {
      balance: walkBalance[0] ?? null,
      dailyLogs: walkLogs,
      withdrawals: walkWithdrawals
    },
    aiLogs,
    supportTickets,
    consents,
    favorites,
    locationLogs,
    auditLogs,
    records,
    recordsLocked: !includeRecords
  });
});
patientRoutes.post("/:id/status", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  const body = await c.req.json();
  if (!body.reason || body.reason.trim().length < 5) {
    return c.json({ error: "Operational reason (>= 5 chars) is required." }, 400);
  }
  if (body.action === "delete_request") {
    await enforcePermission(ctx, "patients.delete", {
      action: "patients.delete",
      moduleKey: "patients",
      targetProject: "patient",
      targetId: patientId
    });
    const approval = await createApprovalRequest(ctx, {
      actionKey: "patients.delete",
      moduleKey: "patients",
      targetProject: "patient",
      targetId: patientId,
      summary: `Permanent erasure of patient account ${patientId}`,
      reason: body.reason,
      payload: { patient_id: patientId }
    });
    return c.json({ queuedApproval: approval }, 202);
  }
  await enforcePermission(ctx, "patients.suspend", {
    action: `patients.${body.action}`,
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId
  });
  const nextStatus = body.action === "suspend" ? "suspended" : body.action === "restrict" ? "restricted" : "active";
  if (nextStatus === "suspended" || nextStatus === "active") {
    await ctx.clients.patient.setAuthUserBan(patientId, nextStatus === "suspended" ? "876000h" : "none");
  }
  await ctx.clients.admin.upsert(
    "admin_account_restrictions",
    {
      target_project: "patient",
      user_id: patientId,
      status: nextStatus,
      reason: body.reason.trim(),
      updated_by: ctx.identity.admin.id,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    },
    "target_project,user_id"
  );
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `patient.account_${body.action}`,
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId,
    newValue: { account_status: nextStatus },
    reason: body.reason.trim(),
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, status: nextStatus });
});
patientRoutes.post("/:id/privacy-export", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  await enforcePermission(ctx, "records.export_sensitive", {
    action: "patients.privacy_export_request",
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId
  });
  const body = await c.req.json().catch(() => ({}));
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Documented compliance reason (>= 6 chars) is required." }, 400);
  }
  const approval = await createApprovalRequest(ctx, {
    actionKey: "records.export_sensitive",
    moduleKey: "medical_records",
    targetProject: "patient",
    targetId: patientId,
    summary: `Authorize privacy/clinical data export bundle for patient ${patientId.slice(0, 8)}`,
    reason,
    payload: { patient_id: patientId }
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});
var doctorRoutes = new Hono3();
doctorRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "doctors.view", { action: "doctors.list", moduleKey: "doctors" });
  const q = (c.req.query("q") ?? "").trim();
  const status = (c.req.query("status") ?? "").trim();
  const onlineFilter = (c.req.query("online") ?? "all").trim();
  const query = {
    select: "id,full_name,phone,years_experience,registration_number,registration_council,verification_status,is_accepting_requests,max_concurrent_consultations,created_at,updated_at",
    order: "created_at.desc",
    limit: "150"
  };
  if (status && status !== "all") {
    query.verification_status = `eq.${status}`;
  }
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    query.or = `(full_name.ilike.*${clean}*,registration_number.ilike.*${clean}*,registration_council.ilike.*${clean}*)`;
  }
  const [doctors, restrictions] = await Promise.all([
    ctx.clients.doctor.select("doctor_profiles", {
      ...query,
      select: "id,full_name,phone,years_experience,registration_number,registration_council,verification_status,is_online:is_accepting_requests,max_concurrent_consultations,created_at,updated_at"
    }).catch(() => []),
    ctx.clients.admin.select("admin_account_restrictions", {
      target_project: "eq.doctor",
      limit: "500"
    }).catch(() => [])
  ]);
  const restrMap = new Map(restrictions.map((r) => [r.user_id, r.status]));
  const rows = doctors.map((d) => ({
    ...d,
    account_status: restrMap.get(d.id) ?? "active"
  })).filter((d) => {
    if (onlineFilter === "online")
      return d.is_online;
    if (onlineFilter === "offline")
      return !d.is_online;
    return true;
  });
  return c.json({ doctors: rows });
});
doctorRoutes.get("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  await enforcePermission(ctx, "doctors.view", {
    action: "doctors.detail_view",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId
  });
  const { doctor, admin } = ctx.clients;
  const didEq = `eq.${doctorId}`;
  const includeRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();
  let clinicalNotes = [];
  let prescriptions = [];
  if (includeRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "doctors.clinical_records_unlock",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: doctorId
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical reason (>= 5 chars) is required to unlock clinical notes and prescriptions." }, 400);
    }
    [clinicalNotes, prescriptions] = await Promise.all([
      doctor.select("clinical_notes", { doctor_id: didEq, order: "created_at.desc", limit: "150" }).catch(() => []),
      doctor.select("prescriptions", { doctor_id: didEq, order: "created_at.desc", limit: "150" }).catch(() => [])
    ]);
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "doctors.clinical_records_viewed",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: doctorId,
      reason,
      ipAddress: ctx.ipAddress,
      result: "success"
    });
  }
  const [
    authUser,
    profiles,
    specialties,
    serviceAreas,
    availability,
    credentials,
    consultations,
    ledger,
    withdrawals,
    bankDetails,
    supportTickets,
    locationLogs,
    moderationReports,
    restrictions,
    auditLogs
  ] = await Promise.all([
    doctor.getAuthUser(doctorId).catch(() => null),
    doctor.select("doctor_profiles", { id: didEq, limit: "1" }),
    doctor.select("doctor_specialties", { doctor_id: didEq }),
    doctor.select("doctor_service_areas", { doctor_id: didEq }),
    doctor.select("doctor_availability", { doctor_id: didEq, order: "weekday.asc", limit: "21" }).catch(() => []),
    doctor.select("doctor_credentials", { doctor_id: didEq, order: "created_at.desc" }).catch(() => []),
    doctor.select("consultation_requests", { doctor_id: didEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    doctor.select("doctor_ledger_entries", { doctor_id: didEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    doctor.select("doctor_withdrawal_requests", { doctor_id: didEq, order: "requested_at.desc", limit: "100" }).catch(() => []),
    doctor.select("doctor_bank_payout_details", { doctor_id: didEq, limit: "1" }).catch(() => []),
    doctor.select("support_requests", { user_id: didEq, order: "created_at.desc", limit: "50" }).catch(() => []),
    doctor.select("consultation_location_logs", { participant_id: didEq, order: "captured_at.desc", limit: "100" }).catch(() => []),
    admin.select("admin_moderation_reports", { target_user_id: didEq, order: "created_at.desc", limit: "50" }).catch(() => []),
    admin.select("admin_account_restrictions", { target_project: "eq.doctor", user_id: didEq, limit: "1" }).catch(() => []),
    admin.select("admin_audit_logs", { target_id: didEq, order: "created_at.desc", limit: "100" }).catch(() => [])
  ]);
  const rawBank = bankDetails[0] ?? null;
  const maskedBank = rawBank ? {
    beneficiary_name: rawBank.beneficiary_name ?? null,
    bank_name: rawBank.bank_name ?? null,
    ifsc_code: rawBank.ifsc_code ?? null,
    upi_id: rawBank.upi_id ?? null,
    account_number_masked: rawBank.account_number ? `****${String(rawBank.account_number).slice(-4)}` : null,
    updated_at: rawBank.updated_at ?? null
  } : null;
  const totalEarnedPaise = ledger.filter((l) => l.entry_type === "consultation_credit").reduce((sum, l) => sum + Number(l.amount_paise ?? 0), 0);
  const totalWithdrawnOrPendingPaise = withdrawals.filter((w) => ["pending", "approved", "paid", "processing"].includes(String(w.status ?? ""))).reduce((sum, w) => sum + Number(w.amount_paise ?? 0), 0);
  const completed = consultations.filter((x) => x.status === "completed").length;
  const declinedOrExpired = consultations.filter((x) => x.status === "declined" || x.status === "expired").length;
  const totalOffered = completed + declinedOrExpired + consultations.filter((x) => x.status === "in_progress").length;
  return c.json({
    authUser,
    profile: profiles[0] ?? null,
    restriction: restrictions[0] ?? { status: "active", reason: null },
    recordsLocked: !includeRecords,
    specialties,
    serviceAreas,
    availability: availability[0] ?? null,
    availabilitySlots: availability,
    credentials,
    consultations,
    clinicalNotes,
    prescriptions,
    ledger,
    withdrawals,
    payoutBankDetails: maskedBank,
    walletSummary: {
      total_earned_paise: totalEarnedPaise,
      withdrawn_or_pending_paise: totalWithdrawnOrPendingPaise,
      available_estimated_paise: Math.max(0, totalEarnedPaise - totalWithdrawnOrPendingPaise)
    },
    supportTickets,
    locationLogs,
    moderationReports,
    auditLogs,
    performance: {
      completedCount: completed,
      acceptanceRatePct: totalOffered > 0 ? Math.round((totalOffered - declinedOrExpired) / totalOffered * 100) : 100,
      cancellationCount: consultations.filter((x) => x.status === "cancelled").length
    }
  });
});
doctorRoutes.patch("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  await enforcePermission(ctx, "doctors.verify", {
    action: "doctors.profile_edit",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId
  });
  const body = await c.req.json().catch(() => ({}));
  const reason = (body.reason ?? "").trim();
  if (reason.length < 5) {
    return c.json({ error: "Audit reason (>= 5 chars) is required to update doctor operations settings." }, 400);
  }
  const patch = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
  if (typeof body.full_name === "string" && body.full_name.trim().length >= 2)
    patch.full_name = body.full_name.trim();
  if (body.years_experience !== void 0)
    patch.years_experience = Math.max(0, Math.min(80, Number(body.years_experience)));
  if (body.max_concurrent_consultations !== void 0) {
    patch.max_concurrent_consultations = Math.max(1, Math.min(20, Number(body.max_concurrent_consultations)));
  }
  if (typeof body.is_accepting_requests === "boolean")
    patch.is_accepting_requests = body.is_accepting_requests;
  if (typeof body.is_online === "boolean")
    patch.is_accepting_requests = body.is_online;
  if (typeof body.bio === "string")
    patch.bio = body.bio.trim();
  const updated = await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, patch);
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "doctor.profile_updated",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
    newValue: { ...patch, is_online: body.is_online },
    reason,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, doctor: updated[0] ?? null });
});
doctorRoutes.post("/:id/verify", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  const body = await c.req.json();
  const requiredPerm = body.status === "suspended" ? "doctors.suspend" : "doctors.verify";
  await enforcePermission(ctx, requiredPerm, {
    action: `doctors.${body.status}`,
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId
  });
  if (!["verified", "rejected", "under_review", "suspended"].includes(body.status)) {
    return c.json({ error: "Invalid verification status." }, 400);
  }
  if (!body.reason || body.reason.trim().length < 5) {
    return c.json({ error: "Reason for verification decision (>= 5 chars) is required." }, 400);
  }
  const prev = await ctx.clients.doctor.select("doctor_profiles", {
    id: `eq.${doctorId}`,
    select: "verification_status",
    limit: "1"
  });
  if (body.status === "suspended") {
    await ctx.clients.doctor.setAuthUserBan(doctorId, "876000h");
    await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, { is_accepting_requests: false }).catch(() => void 0);
  } else if (body.status === "verified") {
    await ctx.clients.doctor.setAuthUserBan(doctorId, "none");
  }
  const updated = await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, {
    verification_status: body.status,
    is_accepting_requests: body.status === "verified",
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  });
  await ctx.clients.admin.upsert(
    "admin_account_restrictions",
    {
      target_project: "doctor",
      user_id: doctorId,
      status: body.status === "suspended" ? "suspended" : "active",
      reason: body.reason.trim(),
      updated_by: ctx.identity.admin.id,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    },
    "target_project,user_id"
  );
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `doctor.verification_${body.status}`,
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
    previousValue: prev[0] ?? null,
    newValue: { verification_status: body.status },
    reason: body.reason.trim(),
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  const verificationTitle = body.status === "verified" ? "Medlive Doctor Profile Verified" : body.status === "suspended" ? "Doctor Account Suspended" : body.status === "rejected" ? "Verification Application Update" : "Profile Under Review";
  const verificationBody = body.status === "verified" ? "Congratulations! Your clinical profile is verified. Go online to receive instant consultations." : body.reason.trim();
  await sendAdminFcmPush(ctx.env, ctx.clients, {
    appTarget: "medlive_doctor",
    userIds: [doctorId],
    notificationType: "doctor_verification",
    title: verificationTitle,
    body: verificationBody,
    data: { verification_status: body.status }
  }).catch(() => void 0);
  return c.json({ doctor: updated[0] ?? null });
});

// src/routes/consultationsAndFinance.ts
var consultationRoutes = new Hono3();
var financeRoutes = new Hono3();
var ALLOWED_INTERVENTION_TRANSITIONS = {
  cancel: ["pending", "offered", "accepted", "searching", "awaiting_payment", "ringing", "requested", "matched"],
  retry_match: ["pending", "offered", "searching", "unmatched", "timeout", "failed", "requested"],
  reassign: ["pending", "offered", "searching", "unmatched", "accepted", "matched", "requested"],
  escalate: ["pending", "offered", "accepted", "in_progress", "searching", "ringing", "in_call", "matched", "awaiting_payment", "requested"]
};
function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = /* @__PURE__ */ __name((deg) => deg * Math.PI / 180, "toRad");
  const r = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Number((2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}
__name(haversineKm, "haversineKm");
function asCoord(v) {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}
__name(asCoord, "asCoord");
consultationRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "consultations.view", {
    action: "consultations.list",
    moduleKey: "consultations"
  });
  const status = (c.req.query("status") ?? "").trim();
  const q = (c.req.query("q") ?? "").trim();
  const query = {
    select: "*",
    order: "created_at.desc",
    limit: "120"
  };
  if (status && status !== "all") {
    query.status = `eq.${status}`;
  }
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    query.or = `(symptoms_summary.ilike.*${clean}*,specialty.ilike.*${clean}*)`;
  }
  const [rows, summaryRows, segMetaRows] = await Promise.all([
    ctx.clients.doctor.select("consultation_requests", query).catch(() => []),
    ctx.clients.doctor.select(
      "consultation_transcript_summaries",
      { select: "consultation_id,segment_count,languages_used", limit: "200" }
    ).catch(() => []),
    ctx.clients.doctor.select(
      "consultation_transcript_segments",
      { select: "consultation_id,detected_language", order: "created_at.desc", limit: "500" }
    ).catch(() => [])
  ]);
  const countByCid = /* @__PURE__ */ new Map();
  const langsByCid = /* @__PURE__ */ new Map();
  for (const seg of segMetaRows) {
    const cid = String(seg.consultation_id ?? "");
    if (!cid)
      continue;
    countByCid.set(cid, (countByCid.get(cid) ?? 0) + 1);
    if (seg.detected_language) {
      if (!langsByCid.has(cid))
        langsByCid.set(cid, /* @__PURE__ */ new Set());
      langsByCid.get(cid).add(String(seg.detected_language).toUpperCase());
    }
  }
  for (const sum of summaryRows) {
    const cid = String(sum.consultation_id ?? "");
    if (!cid)
      continue;
    const sc = Number(sum.segment_count ?? 0);
    if (sc > (countByCid.get(cid) ?? 0))
      countByCid.set(cid, sc);
    if (Array.isArray(sum.languages_used)) {
      if (!langsByCid.has(cid))
        langsByCid.set(cid, /* @__PURE__ */ new Set());
      for (const l of sum.languages_used) {
        if (l)
          langsByCid.get(cid).add(String(l).toUpperCase());
      }
    }
  }
  const enriched = rows.map((r) => {
    const cid = String(r.id ?? "");
    return {
      ...r,
      transcript_segment_count: countByCid.get(cid) ?? 0,
      transcript_languages: Array.from(langsByCid.get(cid) ?? [])
    };
  });
  return c.json({ consultations: enriched });
});
consultationRoutes.get("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const consultationId = c.req.param("id");
  await enforcePermission(ctx, "consultations.view", {
    action: "consultations.detail_view",
    moduleKey: "consultations",
    targetProject: "doctor",
    targetId: consultationId
  });
  const { doctor, patient, admin } = ctx.clients;
  const cidEq = `eq.${consultationId}`;
  const includeClinicalRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();
  let clinicalNotes = [];
  let prescriptions = [];
  let transcriptSegments = [];
  let transcriptSummary = null;
  if (includeClinicalRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "consultations.clinical_records_unlock",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: consultationId
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical reason (>= 5 chars) is required to unlock clinical notes and prescriptions." }, 400);
    }
    const [notesRows, rxRows, segmentRows, summaryRows] = await Promise.all([
      doctor.select("clinical_notes", { consultation_id: cidEq, select: "id,consultation_id,subjective,objective,assessment,plan,approved_at,created_at,updated_at", order: "created_at.desc", limit: "10" }).catch(() => []),
      doctor.select("prescriptions", { consultation_id: cidEq, select: "id,consultation_id,diagnosis,medicines,instructions,follow_up_on,status,pdf_storage_path,signed_at,created_at", order: "created_at.desc", limit: "10" }).catch(() => []),
      doctor.select("consultation_transcript_segments", { consultation_id: cidEq, select: "id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at", order: "started_at_ms.asc,seq.asc", limit: "500" }).catch(() => []),
      doctor.select("consultation_transcript_summaries", { consultation_id: cidEq, select: "consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,updated_at", limit: "1" }).catch(() => [])
    ]);
    clinicalNotes = notesRows;
    prescriptions = rxRows;
    transcriptSegments = segmentRows;
    transcriptSummary = summaryRows[0] ?? null;
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "consultations.clinical_records_viewed",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: consultationId,
      reason,
      ipAddress: ctx.ipAddress,
      result: "success"
    });
  }
  const rows = await doctor.select("consultation_requests", { id: cidEq, select: "*", limit: "1" }).catch(() => []);
  const request = rows[0] ?? null;
  if (!request) {
    return c.json({ error: "Consultation not found." }, 404);
  }
  const [
    patientRows,
    doctorRows,
    offers,
    ledgerEntries,
    walletTx,
    callSessions,
    callSignals,
    messages,
    locationLogs,
    doctorAreas,
    auditTrail
  ] = await Promise.all([
    request.patient_id ? patient.select("patient_profiles", { id: `eq.${request.patient_id}`, select: "id,full_name,phone,locality,preferred_language,created_at", limit: "1" }).catch(() => []) : Promise.resolve([]),
    request.doctor_id ? doctor.select("doctor_profiles", { id: `eq.${request.doctor_id}`, select: "id,full_name,registration_number,verification_status,is_accepting_requests,created_at", limit: "1" }).catch(() => []) : Promise.resolve([]),
    doctor.select("consultation_offers", { consultation_id: cidEq, select: "*", order: "created_at.desc", limit: "30" }).catch(() => []),
    doctor.select("doctor_ledger_entries", { consultation_id: cidEq, select: "*", order: "created_at.desc", limit: "20" }).catch(() => []),
    doctor.select("patient_wallet_transactions", { consultation_id: cidEq, select: "*", order: "created_at.desc", limit: "20" }).catch(() => []),
    doctor.select("audio_call_sessions", { consultation_id: cidEq, select: "*", order: "created_at.desc", limit: "10" }).catch(() => []),
    doctor.select("audio_call_signals", { consultation_id: cidEq, select: "id,sender_role,signal_type,created_at", order: "created_at.desc", limit: "50" }).catch(() => []),
    doctor.select("consultation_messages", { consultation_id: cidEq, select: "id,sender_role,message_type,body,attachment_path,created_at", order: "created_at.asc", limit: "100" }).catch(() => []),
    doctor.select("consultation_location_logs", { consultation_id: cidEq, select: "*", order: "captured_at.desc", limit: "120" }).catch(() => []),
    request.doctor_id ? doctor.select("doctor_service_areas", { doctor_id: `eq.${request.doctor_id}`, select: "id,locality,city,state,radius_km,latitude,longitude,created_at", limit: "5" }).catch(() => []) : Promise.resolve([]),
    admin.select("admin_audit_logs", { target_id: cidEq, select: "id,admin_email,admin_role,action,reason,result,created_at", order: "created_at.desc", limit: "30" }).catch(() => [])
  ]);
  const latestPatientLog = locationLogs.find((l) => l.participant_role === "patient") ?? null;
  const latestDoctorLog = locationLogs.find((l) => l.participant_role === "doctor") ?? null;
  const pLat = asCoord(request.patient_live_latitude) ?? asCoord(latestPatientLog?.latitude);
  const pLng = asCoord(request.patient_live_longitude) ?? asCoord(latestPatientLog?.longitude);
  const dLat = asCoord(request.doctor_live_latitude) ?? asCoord(latestDoctorLog?.latitude);
  const dLng = asCoord(request.doctor_live_longitude) ?? asCoord(latestDoctorLog?.longitude);
  const liveDistanceKm = pLat !== null && pLng !== null && dLat !== null && dLng !== null ? haversineKm(pLat, pLng, dLat, dLng) : null;
  const patientProfileObj = patientRows[0] ?? null;
  const locationTelemetry = {
    patient_live: {
      latitude: pLat,
      longitude: pLng,
      accuracy_meters: asCoord(request.patient_live_accuracy_m) ?? asCoord(latestPatientLog?.accuracy_meters),
      locality: request.patient_locality ?? patientProfileObj?.locality ?? null,
      updated_at: request.patient_location_updated_at ?? latestPatientLog?.captured_at ?? null
    },
    doctor_live: {
      latitude: dLat,
      longitude: dLng,
      accuracy_meters: asCoord(request.doctor_live_accuracy_m) ?? asCoord(latestDoctorLog?.accuracy_meters),
      updated_at: request.doctor_location_updated_at ?? latestDoctorLog?.captured_at ?? null
    },
    doctor_clinic_area: doctorAreas[0] ?? null,
    distance_km: liveDistanceKm,
    logs: locationLogs
  };
  const timeline = [
    { label: "Consultation Requested", timestamp: request.created_at ?? null, detail: `Status: ${request.status}` },
    ...locationLogs.slice(0, 12).map((loc) => ({
      label: `Live GPS \xB7 ${String(loc.participant_role ?? "").toUpperCase()} (${String(loc.event_stage ?? "checkpoint")})`,
      timestamp: loc.captured_at ?? null,
      detail: `${Number(loc.latitude).toFixed(5)}, ${Number(loc.longitude).toFixed(5)}${loc.accuracy_meters != null ? ` (\xB1${Math.round(Number(loc.accuracy_meters))}m)` : ""}`
    })),
    ...callSessions.map((s) => ({
      label: "Audio Call Session",
      timestamp: s.started_at ?? s.created_at ?? null,
      detail: `Session ${String(s.status ?? "unknown")}`
    })),
    ...prescriptions.map((rx) => ({
      label: "Prescription Issued",
      timestamp: rx.created_at ?? null,
      detail: rx.pdf_storage_path ? "Signed PDF generated" : "Draft Rx"
    })),
    ...transcriptSummary ? [{
      label: "Conversation Transcript Summarized",
      timestamp: transcriptSummary.updated_at ?? null,
      detail: `${String(transcriptSummary.segment_count ?? transcriptSegments.length)} utterances saved`
    }] : []
  ];
  return c.json({
    consultation: request,
    records_locked: !includeClinicalRecords,
    tabs: {
      request,
      patient: patientRows[0] ?? null,
      doctor: doctorRows[0] ?? null,
      matching_offers: offers,
      payment: { wallet_transactions: walletTx, doctor_ledger_entries: ledgerEntries },
      call_session: { sessions: callSessions, signals: callSignals },
      location_telemetry: locationTelemetry,
      messages,
      clinical_notes: clinicalNotes,
      prescriptions,
      transcript_segments: transcriptSegments,
      transcript_summary: transcriptSummary,
      timeline,
      audit_trail: auditTrail
    }
  });
});
consultationRoutes.post("/:id/action", async (c) => {
  const ctx = c.get("adminCtx");
  const consultationId = c.req.param("id");
  await enforcePermission(ctx, "consultations.intervene", {
    action: "consultations.intervene",
    moduleKey: "consultations",
    targetProject: "doctor",
    targetId: consultationId
  });
  const body = await c.req.json().catch(() => ({}));
  const action = body.action;
  const reason = (body.reason ?? "").trim();
  if (!action || !(action in ALLOWED_INTERVENTION_TRANSITIONS)) {
    return c.json({ error: "Invalid consultation action. Allowed: cancel, retry_match, reassign, escalate." }, 400);
  }
  if (reason.length < 5) {
    return c.json({ error: "Reason (>= 5 chars) is required for consultation intervention." }, 400);
  }
  const rows = await ctx.clients.doctor.select("consultation_requests", {
    id: `eq.${consultationId}`,
    select: "id,status,patient_id,doctor_id",
    limit: "1"
  }).catch(() => []);
  const current = rows[0];
  if (!current) {
    return c.json({ error: "Consultation not found." }, 404);
  }
  const currentStatus = String(current.status ?? "").toLowerCase();
  const allowedStates = ALLOWED_INTERVENTION_TRANSITIONS[action];
  if (!allowedStates || !allowedStates.includes(currentStatus)) {
    return c.json(
      { error: `Illegal state transition: cannot '${action}' consultation currently in '${current.status}' state.` },
      409
    );
  }
  let nextStatus = current.status;
  let nextDoctorId = current.doctor_id ?? null;
  if (action === "cancel") {
    nextStatus = "cancelled";
  } else if (action === "retry_match") {
    nextStatus = "searching";
  } else if (action === "reassign") {
    const candidateId = (body.target_doctor_id ?? "").trim();
    if (!candidateId) {
      return c.json({ error: "target_doctor_id is required to reassign a consultation." }, 400);
    }
    const docCheck = await ctx.clients.doctor.select("doctor_profiles", {
      id: `eq.${candidateId}`,
      select: "id,verification_status",
      limit: "1"
    }).catch(() => []);
    if (!docCheck[0] || docCheck[0].verification_status !== "verified") {
      return c.json({ error: "Reassignment rejected: target doctor must exist and hold 'verified' status." }, 409);
    }
    nextDoctorId = candidateId;
    nextStatus = "offered";
  }
  if (nextStatus !== current.status || nextDoctorId !== (current.doctor_id ?? null)) {
    await ctx.clients.doctor.update(
      "consultation_requests",
      { id: `eq.${consultationId}` },
      { status: nextStatus, doctor_id: nextDoctorId, updated_at: (/* @__PURE__ */ new Date()).toISOString() }
    );
  }
  if (action === "escalate") {
    await ctx.clients.admin.insert("admin_incidents", {
      severity: "warning",
      component: "consultation_matching",
      title: `Escalated consultation ${consultationId}`,
      detail: `Escalated by ${ctx.identity.admin.email}: ${reason}`,
      status: "open"
    });
  }
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `consultation.${action}`,
    moduleKey: "consultations",
    targetProject: "doctor",
    targetId: consultationId,
    previousValue: { status: current.status },
    newValue: { status: nextStatus, action },
    reason,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, consultation_id: consultationId, previous_status: current.status, new_status: nextStatus });
});
financeRoutes.get("/summary", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "finance.view", {
    action: "finance.summary_view",
    moduleKey: "finance"
  });
  const { doctor, patient } = ctx.clients;
  const [wallets, walletTransactions, doctorLedger, doctorWithdrawals, walkWithdrawals] = await Promise.all([
    doctor.select("patient_wallets", {
      select: "patient_id,balance_paise,updated_at",
      order: "updated_at.desc",
      limit: "100"
    }).catch(() => []),
    doctor.select(
      "patient_wallet_transactions",
      {
        select: "id,patient_id,entry_type,amount_paise,balance_after_paise,consultation_id,walk_withdrawal_id,description,created_at",
        order: "created_at.desc",
        limit: "100"
      }
    ).catch(() => []),
    doctor.select(
      "doctor_ledger_entries",
      {
        select: "id,doctor_id,consultation_id,entry_type,amount_paise,description,created_at",
        order: "created_at.desc",
        limit: "100"
      }
    ).catch(() => []),
    doctor.select(
      "doctor_withdrawal_requests",
      {
        select: "id,doctor_id,amount_paise,method,upi_id,status,requested_at,reviewed_at,processed_at,admin_note,transfer_reference",
        order: "requested_at.desc",
        limit: "100"
      }
    ).catch(() => []),
    patient.select(
      "patient_walk_withdrawals",
      {
        select: "id,patient_id,coins_spent,amount_paise,channel,destination_label,status,created_at",
        order: "created_at.desc",
        limit: "100"
      }
    ).catch(() => [])
  ]);
  const totalPatientLiabilityPaise = wallets.reduce((acc, w) => acc + Number(w.balance_paise ?? 0), 0);
  const totalWalletTopupsPaise = walletTransactions.filter((tx) => tx.entry_type === "topup" || tx.entry_type === "credit").reduce((acc, tx) => acc + Math.abs(Number(tx.amount_paise ?? 0)), 0);
  const totalConsultDebitsPaise = walletTransactions.filter((tx) => tx.entry_type === "consultation_debit" || tx.entry_type === "debit").reduce((acc, tx) => acc + Math.abs(Number(tx.amount_paise ?? 0)), 0);
  const pendingDoctorPayoutPaise = doctorWithdrawals.filter((w) => w.status === "pending" || w.status === "requested" || w.status === "under_review").reduce((acc, w) => acc + Number(w.amount_paise ?? 0), 0);
  const pendingWalkPayoutPaise = walkWithdrawals.filter((w) => w.status === "pending" || w.status === "pending_review").reduce((acc, w) => acc + Number(w.amount_paise ?? 0), 0);
  const debitCounts = /* @__PURE__ */ new Map();
  for (const tx of walletTransactions) {
    if (tx.consultation_id && (tx.entry_type === "consultation_debit" || tx.entry_type === "debit")) {
      const k = `${tx.patient_id}:${tx.consultation_id}`;
      debitCounts.set(k, (debitCounts.get(k) ?? 0) + 1);
    }
  }
  const duplicateAlerts = [];
  for (const [key, count3] of debitCounts.entries()) {
    if (count3 > 1) {
      duplicateAlerts.push({
        type: "duplicate_consultation_debit",
        key,
        count: count3,
        detail: `${count3} debit ledger entries detected for patient:consultation ${key}`
      });
    }
  }
  return c.json({
    reconciliation: {
      total_patient_wallet_liability_paise: totalPatientLiabilityPaise,
      recent_topups_paise: totalWalletTopupsPaise,
      recent_consult_debits_paise: totalConsultDebitsPaise,
      pending_doctor_payout_paise: pendingDoctorPayoutPaise,
      pending_walk_payout_paise: pendingWalkPayoutPaise
    },
    duplicate_alerts: duplicateAlerts,
    patient_wallets: wallets,
    wallet_transactions: walletTransactions,
    doctor_ledger: doctorLedger,
    doctor_withdrawals: doctorWithdrawals,
    walk_withdrawals: walkWithdrawals
  });
});
financeRoutes.post("/adjustments", async (c) => {
  const ctx = c.get("adminCtx");
  const body = await c.req.json().catch(() => ({}));
  const ledgerType = body.ledger_type;
  const targetId = (body.target_id ?? "").trim();
  const direction = body.direction;
  const amountPaise = Math.trunc(Number(body.amount_paise ?? 0));
  const reason = (body.reason ?? "").trim();
  await enforcePermission(ctx, "finance.ledger_adjust", {
    action: "finance.ledger_adjust_request",
    moduleKey: "finance",
    targetProject: "doctor",
    targetId
  });
  if (ledgerType !== "patient_wallet" && ledgerType !== "doctor_ledger") {
    return c.json({ error: "ledger_type must be 'patient_wallet' or 'doctor_ledger'." }, 400);
  }
  if (!targetId) {
    return c.json({ error: "target_id (patient_id or doctor_id) is required." }, 400);
  }
  if (direction !== "credit" && direction !== "debit") {
    return c.json({ error: "direction must be 'credit' or 'debit'." }, 400);
  }
  if (!Number.isFinite(amountPaise) || amountPaise <= 0 || amountPaise > 1e7) {
    return c.json({ error: "amount_paise must be between 1 and 10,000,000 paise." }, 400);
  }
  if (reason.length < 8) {
    return c.json({ error: "A clear audit reason (>= 8 chars) is required for ledger adjustments." }, 400);
  }
  const signedAmount = direction === "credit" ? amountPaise : -amountPaise;
  const approval = await createApprovalRequest(ctx, {
    actionKey: "finance.ledger_adjust",
    moduleKey: "finance",
    targetProject: "doctor",
    targetId,
    summary: `Recorded ${direction} of \u20B9${(amountPaise / 100).toFixed(2)} on ${ledgerType} (${targetId.slice(0, 8)})`,
    reason,
    payload: { ledger_type: ledgerType, target_id: targetId, direction, amount_paise: amountPaise, signed_amount_paise: signedAmount }
  });
  return c.json(
    {
      queued_for_approval: true,
      approval_id: approval.id,
      status: approval.status,
      message: "Ledger adjustment queued for two-person co-approval. Direct wallet overwrites are disabled."
    },
    202
  );
});
financeRoutes.post("/payouts/:id/decision", async (c) => {
  const ctx = c.get("adminCtx");
  const payoutId = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  await enforcePermission(ctx, "finance.payout_approve", {
    action: "finance.payout_decision_request",
    moduleKey: "finance",
    targetProject: body.payout_source === "walk_withdrawal" ? "patient" : "doctor",
    targetId: payoutId
  });
  const payoutSource = body.payout_source ?? "doctor_withdrawal";
  const decision = body.decision;
  const reason = (body.reason ?? "").trim();
  if (decision !== "approve" && decision !== "reject") {
    return c.json({ error: "decision must be 'approve' or 'reject'." }, 400);
  }
  if (reason.length < 6) {
    return c.json({ error: "Reason (>= 6 chars) is required." }, 400);
  }
  const approval = await createApprovalRequest(ctx, {
    actionKey: "finance.payout_approve",
    moduleKey: "finance",
    targetProject: payoutSource === "walk_withdrawal" ? "patient" : "doctor",
    targetId: payoutId,
    summary: `${decision === "approve" ? "Approve" : "Reject"} ${payoutSource} (${payoutId.slice(0, 8)})`,
    reason,
    payload: {
      payout_source: payoutSource,
      payout_id: payoutId,
      decision,
      transfer_reference: (body.transfer_reference ?? "").trim() || null
    }
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

// src/routes/operationsAndGovernance.ts
var walkEarnRoutes = new Hono3();
var recordsRoutes = new Hono3();
var carecoreRoutes = new Hono3();
var commsRoutes = new Hono3();
var supportRoutes = new Hono3();
var analyticsRoutes = new Hono3();
var configRoutes = new Hono3();
var infraRoutes = new Hono3();
var securityRoutes = new Hono3();
var auditRoutes = new Hono3();
walkEarnRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.view", { action: "walk.dashboard_view", moduleKey: "walk_earn" });
  const { patient, admin } = ctx.clients;
  const [balances, dailyLogs, transactions, withdrawals, riskFlags, rewardConfigs] = await Promise.all([
    patient.select(
      "patient_walk_balances",
      { select: "*", order: "lifetime_steps.desc", limit: "50" }
    ).catch(() => []),
    patient.select("patient_walk_daily_logs", { select: "*", order: "activity_date.desc", limit: "60" }).catch(() => []),
    patient.select("patient_walk_transactions", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_walk_risk_flags", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_walk_reward_configs", { select: "*", order: "version_num.desc", limit: "15" }).catch(() => [])
  ]);
  const totalSteps = balances.reduce((sum, b) => sum + Number(b.lifetime_steps ?? 0), 0);
  const activeCoins = balances.reduce((sum, b) => sum + Number(b.coin_balance ?? 0), 0);
  return c.json({
    summary: { total_steps: totalSteps, active_coin_liability: activeCoins, active_config: rewardConfigs.find((r) => Boolean(r.is_active)) ?? rewardConfigs[0] ?? null },
    balances,
    daily_logs: dailyLogs,
    transactions,
    withdrawals,
    risk_flags: riskFlags,
    reward_configs: rewardConfigs
  });
});
walkEarnRoutes.post("/risk-flags/:id/moderate", async (c) => {
  const ctx = c.get("adminCtx");
  const flagId = c.req.param("id");
  await enforcePermission(ctx, "walk.moderate", {
    action: "walk.moderate_flag",
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: flagId
  });
  const body = await c.req.json().catch(() => ({}));
  if (body.status !== "cleared" && body.status !== "frozen") {
    return c.json({ error: "status must be 'cleared' or 'frozen'." }, 400);
  }
  const note = (body.note ?? "").trim();
  if (note.length < 4) {
    return c.json({ error: "Investigation note (>= 4 chars) is required." }, 400);
  }
  await ctx.clients.admin.update("admin_walk_risk_flags", { id: `eq.${flagId}` }, {
    status: body.status,
    investigated_by: ctx.identity.admin.id,
    note
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `walk.flag_${body.status}`,
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: flagId,
    newValue: { status: body.status, note },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, flag_id: flagId, status: body.status });
});
walkEarnRoutes.post("/risk-flags", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.moderate", {
    action: "walk.flag_create",
    moduleKey: "walk_earn",
    targetProject: "patient"
  });
  const body = await c.req.json().catch(() => ({}));
  const patientId = (body.patient_id ?? "").trim();
  const note = (body.note ?? "").trim();
  const flagType = body.flag_type ?? "step_spike";
  if (!patientId || note.length < 4) {
    return c.json({ error: "patient_id and investigation note (>= 4 chars) are required." }, 400);
  }
  const inserted = await ctx.clients.admin.insert("admin_walk_risk_flags", {
    patient_id: patientId,
    activity_date: body.activity_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
    steps_reported: Number(body.steps_reported ?? 0),
    flag_type: flagType,
    status: "open",
    investigated_by: ctx.identity.admin.id,
    note
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "walk.risk_flag_created",
    moduleKey: "walk_earn",
    targetProject: "patient",
    targetId: patientId,
    newValue: { flag_type: flagType, steps_reported: body.steps_reported },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, flag: inserted[0] ?? null }, 201);
});
walkEarnRoutes.post("/config/propose", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.config_change", {
    action: "walk.config_change_request",
    moduleKey: "walk_earn",
    targetProject: "admin"
  });
  const body = await c.req.json().catch(() => ({}));
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Change reason (>= 6 chars) is required." }, 400);
  }
  const approval = await createApprovalRequest(ctx, {
    actionKey: "walk.config_change",
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: "walk_reward_config",
    summary: `Update Walk&Earn reward rules (${body.coins_per_1000_steps ?? 20} coins/1000 steps, paused=${Boolean(body.is_campaign_paused)})`,
    reason,
    payload: {
      coins_per_1000_steps: Number(body.coins_per_1000_steps ?? 20),
      paise_per_coin: Number(body.paise_per_coin ?? 10),
      daily_step_cap: Number(body.daily_step_cap ?? 3e4),
      min_wallet_redeem_coins: Number(body.min_wallet_redeem_coins ?? 50),
      min_payout_withdraw_coins: Number(body.min_payout_withdraw_coins ?? 200),
      is_campaign_paused: Boolean(body.is_campaign_paused),
      change_reason: reason
    }
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});
recordsRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "records.view_restricted", {
    action: "records.queue_view",
    moduleKey: "medical_records"
  });
  const unlockReason = (c.req.query("reason") ?? "").trim();
  const [vaultDocs, prescriptions, notes, transcriptSegments, transcriptSummaries] = await Promise.all([
    ctx.clients.patient.select("patient_health_records", {
      select: "id,patient_id,title,record_type,file_name,mime_type,storage_path,created_at",
      order: "created_at.desc",
      limit: "60"
    }).catch(() => []),
    ctx.clients.doctor.select("prescriptions", {
      select: "id,consultation_id,doctor_id,patient_id,pdf_storage_path,signed_at,created_at",
      order: "created_at.desc",
      limit: "60"
    }).catch(() => []),
    ctx.clients.doctor.select("clinical_notes", {
      select: "id,consultation_id,doctor_id,diagnosis,created_at",
      order: "created_at.desc",
      limit: "60"
    }).catch(() => []),
    ctx.clients.doctor.select("consultation_transcript_segments", {
      select: "id,consultation_id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at",
      order: "created_at.desc",
      limit: "120"
    }).catch(() => []),
    ctx.clients.doctor.select("consultation_transcript_summaries", {
      select: "consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,updated_at",
      order: "updated_at.desc",
      limit: "60"
    }).catch(() => [])
  ]);
  if (unlockReason.length >= 5) {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "records.restricted_audit_access",
      moduleKey: "medical_records",
      targetProject: "patient",
      reason: unlockReason,
      ipAddress: ctx.ipAddress,
      result: "success"
    });
  }
  return c.json({
    vault_documents: vaultDocs,
    prescriptions,
    clinical_notes: notes,
    transcript_segments: transcriptSegments,
    transcript_summaries: transcriptSummaries,
    r2_binding_configured: Boolean(ctx.env.R2_BUCKET_NAME && ctx.env.R2_ACCOUNT_ID)
  });
});
carecoreRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "ai.view", { action: "ai.dashboard_view", moduleKey: "carecore_ai" });
  const { patient, admin } = ctx.clients;
  const [logs, promptVersions, safetyReviews] = await Promise.all([
    patient.select(
      "carecore_ai_logs",
      {
        select: "id,patient_id,detected_specialty,urgency_level,model_name,user_prompt,ai_response,created_at",
        order: "created_at.desc",
        limit: "100"
      }
    ).catch(() => []),
    admin.select("admin_ai_prompt_versions", { select: "*", order: "version_num.desc", limit: "20" }).catch(() => []),
    admin.select("admin_ai_safety_reviews", { select: "*", order: "created_at.desc", limit: "50" }).catch(() => [])
  ]);
  const byUrgency = {};
  const bySpecialty = {};
  for (const row of logs) {
    const urg = String(row.urgency_level ?? "routine");
    const spec = String(row.detected_specialty ?? "General Medicine");
    byUrgency[urg] = (byUrgency[urg] ?? 0) + 1;
    bySpecialty[spec] = (bySpecialty[spec] ?? 0) + 1;
  }
  return c.json({
    telemetry: {
      total_recent_queries: logs.length,
      by_urgency: byUrgency,
      by_specialty: bySpecialty,
      active_prompt: promptVersions.find((v) => Boolean(v.is_active)) ?? promptVersions[0] ?? null
    },
    logs,
    prompt_versions: promptVersions,
    safety_reviews: safetyReviews
  });
});
carecoreRoutes.post("/prompts/propose", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "ai.config_change", {
    action: "ai.prompt_change_request",
    moduleKey: "carecore_ai",
    targetProject: "admin"
  });
  const body = await c.req.json().catch(() => ({}));
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Change note (>= 6 chars) is required." }, 400);
  }
  const approval = await createApprovalRequest(ctx, {
    actionKey: "ai.config_change",
    moduleKey: "carecore_ai",
    targetProject: "admin",
    targetId: body.rollback_version_num ? `prompt_v${body.rollback_version_num}` : "carecore_ai_prompt",
    summary: body.rollback_version_num ? `Rollback CareCore AI prompt to v${body.rollback_version_num}` : `Publish CareCore AI config (${body.model_name ?? "gemini"}, paused=${Boolean(body.is_paused)})`,
    reason,
    payload: {
      model_name: body.model_name ?? "gemini-2.5-flash",
      system_prompt: body.system_prompt ?? "",
      rate_limit_per_hour: Number(body.rate_limit_per_hour ?? 30),
      is_paused: Boolean(body.is_paused),
      rollback_version_num: body.rollback_version_num ?? null,
      change_note: reason
    }
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});
carecoreRoutes.post("/safety/:id/resolve", async (c) => {
  const ctx = c.get("adminCtx");
  const reviewId = c.req.param("id");
  await enforcePermission(ctx, "ai.config_change", {
    action: "ai.safety_resolve",
    moduleKey: "carecore_ai",
    targetProject: "admin",
    targetId: reviewId
  });
  const body = await c.req.json().catch(() => ({}));
  if (!body.status || !["reviewed", "escalated", "resolved"].includes(body.status)) {
    return c.json({ error: "Invalid review_status." }, 400);
  }
  await ctx.clients.admin.update("admin_ai_safety_reviews", { id: `eq.${reviewId}` }, {
    review_status: body.status,
    reviewer_id: ctx.identity.admin.id,
    reviewer_note: (body.note ?? "").trim() || null,
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "ai.safety_review_updated",
    moduleKey: "carecore_ai",
    targetProject: "admin",
    targetId: reviewId,
    newValue: { review_status: body.status, note: body.note },
    reason: body.note ?? null,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, id: reviewId, status: body.status });
});
async function appendRemoteNotificationsToDoctor(ctx, appTargets, entry) {
  if (!ctx.clients.doctor.isConfigured) {
    return { ok: false, error: "Doctor Supabase client is not configured" };
  }
  let mirroredAny = false;
  let lastError;
  for (const appTarget of appTargets) {
    try {
      const existingRows = await ctx.clients.doctor.select("app_remote_configs", {
        app_target: `eq.${appTarget}`,
        select: "config",
        limit: "1"
      }).catch(() => []);
      const prevConfig = existingRows[0]?.config && typeof existingRows[0].config === "object" ? existingRows[0].config : {};
      const prevList = Array.isArray(prevConfig.recent_notifications) ? prevConfig.recent_notifications : [];
      const mergedList = [
        entry,
        ...prevList.filter((item) => item && String(item.id ?? "") !== entry.id)
      ].slice(0, 15);
      await ctx.clients.doctor.upsert(
        "app_remote_configs",
        {
          app_target: appTarget,
          config: {
            ...prevConfig,
            recent_notifications: mergedList
          },
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        },
        "app_target"
      );
      mirroredAny = true;
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Could not mirror to app_remote_configs";
    }
  }
  return { ok: mirroredAny, ...lastError && !mirroredAny ? { error: lastError } : {} };
}
__name(appendRemoteNotificationsToDoctor, "appendRemoteNotificationsToDoctor");
commsRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "comms.view", { action: "comms.view", moduleKey: "communication" });
  const [campaigns, reports, tokenRows] = await Promise.all([
    ctx.clients.admin.select("admin_notification_campaigns", { select: "*", order: "created_at.desc", limit: "50" }).catch(() => []),
    ctx.clients.admin.select("admin_moderation_reports", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    ctx.clients.doctor.select("device_push_tokens", { select: "app_target", limit: "1000" }).catch(() => [])
  ]);
  const patientTokens = tokenRows.filter((row) => row.app_target === "medlive_patient").length;
  const doctorTokens = tokenRows.filter((row) => row.app_target === "medlive_doctor").length;
  return c.json({
    campaigns,
    moderation_reports: reports,
    push_stats: {
      fcm_configured: Boolean(ctx.env.FCM_SERVICE_ACCOUNT_JSON?.trim()),
      fcm_relay_available: Boolean(ctx.env.DOCTOR_SUPABASE_URL?.trim() && ctx.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY?.trim()),
      patient_tokens: patientTokens,
      doctor_tokens: doctorTokens,
      in_app_mirror: ctx.clients.doctor.isConfigured
    }
  });
});
commsRoutes.get("/lookup-users", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "comms.view", { action: "comms.lookup_users", moduleKey: "communication" });
  const audience = c.req.query("audience") ?? "single_patient";
  const q = (c.req.query("q") ?? "").trim().replace(/[,%()*]/g, " ");
  const isDoctor = audience === "single_doctor";
  if (isDoctor) {
    const query2 = {
      select: "id,full_name,email,phone,verification_status",
      order: "created_at.desc",
      limit: "20"
    };
    if (q.length > 0) {
      query2.or = `(full_name.ilike.*${q}*,email.ilike.*${q}*,phone.ilike.*${q}*)`;
    }
    const rows2 = await ctx.clients.doctor.select("doctor_profiles", query2).catch(() => []);
    return c.json({ users: rows2 });
  }
  const query = {
    select: "id,full_name,email,phone",
    order: "created_at.desc",
    limit: "20"
  };
  if (q.length > 0) {
    query.or = `(full_name.ilike.*${q}*,email.ilike.*${q}*,phone.ilike.*${q}*)`;
  }
  const rows = await ctx.clients.patient.select("patient_profiles", query).catch(() => []);
  return c.json({ users: rows });
});
async function dispatchCampaignPayload(ctx, params) {
  const appTarget = params.audience === "all_doctors" || params.audience === "single_doctor" ? "medlive_doctor" : params.audience === "both_apps" || params.audience === "emergency_broadcast" ? "all" : "medlive_patient";
  const broadcast = params.audience === "all_patients" || params.audience === "all_doctors" || params.audience === "both_apps" || params.audience === "emergency_broadcast";
  let fcmError;
  let fcmResult = await sendAdminFcmPush(ctx.env, ctx.clients, {
    appTarget,
    broadcast,
    userIds: broadcast || !params.targetUserId ? void 0 : [params.targetUserId],
    notificationType: params.notificationType,
    channel: params.priority === "urgent" ? "medlive_calls" : "medlive_updates",
    title: params.title,
    body: params.body,
    data: {
      campaign_id: params.campaignId,
      audience: params.audience,
      priority: params.priority,
      ...params.deepLink ? { deep_link: params.deepLink } : {}
    }
  }).catch((err) => {
    fcmError = err instanceof Error ? err.message : "FCM dispatch failed";
    return { configured: Boolean(ctx.env.FCM_SERVICE_ACCOUNT_JSON?.trim()), targets: 0, sent: 0, failed: 0 };
  });
  const doctorBase = String(ctx.env.DOCTOR_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const doctorKey = String(ctx.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!fcmResult.configured && doctorBase && doctorKey) {
    try {
      const relayRes = await fetch(`${doctorBase}/functions/v1/push-tokens`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: doctorKey,
          Authorization: `Bearer ${doctorKey}`,
          "x-medlive-internal-key": doctorKey
        },
        body: JSON.stringify({
          action: "dispatch",
          app_target: appTarget,
          broadcast,
          user_ids: broadcast || !params.targetUserId ? void 0 : [params.targetUserId],
          notification_type: params.notificationType,
          channel: params.priority === "urgent" ? "medlive_calls" : "medlive_updates",
          title: params.title,
          body: params.body,
          data: {
            campaign_id: params.campaignId,
            audience: params.audience,
            priority: params.priority,
            ...params.deepLink ? { deep_link: params.deepLink } : {}
          }
        })
      });
      if (relayRes.ok) {
        const relayJson = await relayRes.json().catch(() => ({}));
        fcmResult = {
          configured: Boolean(relayJson.configured),
          targets: Number(relayJson.targets ?? 0),
          sent: Number(relayJson.sent ?? 0),
          failed: Number(relayJson.failed ?? 0)
        };
        if (fcmResult.configured) {
          fcmError = void 0;
        }
      } else {
        const detail = await relayRes.text().catch(() => "");
        fcmError = `Doctor push-tokens relay HTTP ${relayRes.status}${detail ? `: ${detail.slice(0, 120)}` : ""}`;
      }
    } catch (relayErr) {
      fcmError = relayErr instanceof Error ? relayErr.message : "Doctor push-tokens relay failed";
    }
  }
  const mirrorTargets = appTarget === "all" ? ["medlive_patient", "medlive_doctor"] : [appTarget];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const mirrorResult = await appendRemoteNotificationsToDoctor(ctx, mirrorTargets, {
    id: params.campaignId,
    title: params.title,
    body: params.body,
    notification_type: params.notificationType,
    audience: params.audience,
    target_user_id: params.targetUserId,
    deep_link: params.deepLink || null,
    priority: params.priority,
    created_at: nowIso,
    created_at_ms: Date.now()
  });
  return {
    ...fcmResult,
    remote_mirror_synced: mirrorResult.ok,
    ...mirrorResult.error ? { remote_mirror_error: mirrorResult.error } : {},
    ...fcmError ? { error: fcmError } : {}
  };
}
__name(dispatchCampaignPayload, "dispatchCampaignPayload");
commsRoutes.post("/campaigns", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "comms.send", { action: "comms.campaign_create", moduleKey: "communication", targetProject: "admin" });
  const body = await c.req.json().catch(() => ({}));
  const title2 = (body.title ?? "").trim();
  const messageBody = (body.body ?? "").trim();
  const audience = body.audience ?? "all_patients";
  const targetUserId = (body.target_user_id ?? "").trim();
  const rawType = (body.notification_type ?? (audience === "emergency_broadcast" ? "emergency_broadcast" : "announcement")).trim().toLowerCase();
  const customType = (body.custom_type_label ?? "").trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  const notificationType = rawType === "custom" && customType ? `custom_${customType}` : (rawType || "announcement").slice(0, 48);
  const priority = body.priority === "urgent" || audience === "emergency_broadcast" || notificationType === "emergency_broadcast" ? "urgent" : "standard";
  const deepLink = (body.deep_link ?? "").trim().slice(0, 64);
  if (title2.length < 3 || messageBody.length < 5) {
    return c.json({ error: "Campaign title and body are required." }, 400);
  }
  if ((audience === "single_patient" || audience === "single_doctor") && !/^[0-9a-f-]{36}$/i.test(targetUserId)) {
    return c.json({ error: "A valid target user UUID is required for targeted campaigns." }, 400);
  }
  const dispatchId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `cmp-${Date.now()}`;
  let pushDelivery = { configured: false, targets: 0, sent: 0, failed: 0 };
  if (body.mode === "send_now") {
    pushDelivery = await dispatchCampaignPayload(ctx, {
      campaignId: dispatchId,
      title: title2,
      body: messageBody,
      audience,
      targetUserId: targetUserId || null,
      notificationType,
      deepLink,
      priority
    });
  }
  const baseRecord = {
    title: title2,
    body: messageBody,
    audience,
    target_user_id: targetUserId || null,
    status: body.mode === "send_now" ? "sent" : "draft",
    sent_count: body.mode === "send_now" ? pushDelivery.sent : 0,
    failed_count: body.mode === "send_now" ? pushDelivery.failed : 0,
    created_by: ctx.identity.admin.id
  };
  const inserted = await ctx.clients.admin.insert("admin_notification_campaigns", {
    ...baseRecord,
    notification_type: notificationType,
    deep_link: deepLink || null,
    priority
  }).catch(async () => {
    const safeAudience = audience === "both_apps" ? "emergency_broadcast" : audience;
    return ctx.clients.admin.insert("admin_notification_campaigns", {
      ...baseRecord,
      audience: safeAudience
    });
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: body.mode === "send_now" ? "comms.campaign_dispatched" : "comms.campaign_drafted",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: inserted[0]?.id ?? null,
    newValue: {
      title: title2,
      audience,
      notification_type: notificationType,
      deep_link: deepLink || null,
      priority,
      mode: body.mode ?? "draft",
      push_delivery: pushDelivery
    },
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, campaign: inserted[0] ?? null, push_delivery: pushDelivery }, 201);
});
commsRoutes.post("/campaigns/:id/resend", async (c) => {
  const ctx = c.get("adminCtx");
  const campaignId = c.req.param("id");
  await enforcePermission(ctx, "comms.send", {
    action: "comms.campaign_resend",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: campaignId
  });
  const rows = await ctx.clients.admin.select("admin_notification_campaigns", { id: `eq.${campaignId}`, limit: "1" });
  const existing = rows[0];
  if (!existing) {
    return c.json({ error: "Campaign not found." }, 404);
  }
  const dispatchId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${campaignId}-${Date.now()}`;
  const pushDelivery = await dispatchCampaignPayload(ctx, {
    campaignId: dispatchId,
    title: existing.title,
    body: existing.body,
    audience: existing.audience ?? "both_apps",
    targetUserId: existing.target_user_id ?? null,
    notificationType: existing.notification_type ?? "announcement",
    deepLink: existing.deep_link ?? "",
    priority: existing.priority === "urgent" ? "urgent" : "standard"
  });
  await ctx.clients.admin.update("admin_notification_campaigns", { id: `eq.${campaignId}` }, {
    status: "sent",
    sent_count: pushDelivery.sent,
    failed_count: pushDelivery.failed
  }).catch(() => void 0);
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "comms.campaign_dispatched",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: campaignId,
    newValue: { push_delivery: pushDelivery },
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, push_delivery: pushDelivery });
});
commsRoutes.post("/moderation/:id/decide", async (c) => {
  const ctx = c.get("adminCtx");
  const reportId = c.req.param("id");
  await enforcePermission(ctx, "comms.moderate", {
    action: "comms.moderate_report",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: reportId
  });
  const body = await c.req.json().catch(() => ({}));
  if (!body.status || !["under_review", "warned", "blocked", "dismissed"].includes(body.status)) {
    return c.json({ error: "Invalid moderation status." }, 400);
  }
  await ctx.clients.admin.update("admin_moderation_reports", { id: `eq.${reportId}` }, {
    status: body.status,
    handled_by: ctx.identity.admin.id,
    resolution_note: (body.resolution_note ?? "").trim() || null,
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `comms.moderation_${body.status}`,
    moduleKey: "communication",
    targetProject: "admin",
    targetId: reportId,
    newValue: { status: body.status, resolution_note: body.resolution_note },
    reason: body.resolution_note ?? null,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, id: reportId, status: body.status });
});
supportRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "support.view", { action: "support.list", moduleKey: "support" });
  const { patient, doctor, admin } = ctx.clients;
  const [patientTickets, doctorTickets, caseNotes] = await Promise.all([
    patient.select("support_requests", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    doctor.select("support_requests", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_support_case_notes", { select: "*", order: "created_at.desc", limit: "100" }).catch(() => [])
  ]);
  const combined = [
    ...patientTickets.map((t) => ({ ...t, source_project: "patient" })),
    ...doctorTickets.map((t) => ({ ...t, source_project: "doctor" }))
  ];
  const unified = combined.sort((a, b) => String(b["created_at"] ?? "").localeCompare(String(a["created_at"] ?? "")));
  return c.json({ tickets: unified, case_notes: caseNotes });
});
supportRoutes.get("/:source/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const source = c.req.param("source");
  const ticketId = c.req.param("id");
  await enforcePermission(ctx, "support.view", {
    action: "support.case_detail",
    moduleKey: "support",
    targetProject: source === "doctor" ? "doctor" : "patient",
    targetId: ticketId
  });
  if (source !== "patient" && source !== "doctor") {
    return c.json({ error: "source must be 'patient' or 'doctor'." }, 400);
  }
  const client = source === "doctor" ? ctx.clients.doctor : ctx.clients.patient;
  const ticketRows = await client.select("support_requests", { id: `eq.${ticketId}`, limit: "1" }).catch(() => []);
  const ticket = ticketRows[0] ?? null;
  if (!ticket) {
    return c.json({ error: "Support ticket not found." }, 404);
  }
  const userId = String(ticket["user_id"] ?? "");
  const [userProfileRows, consultations, walletTxs, caseNotes] = await Promise.all([
    userId ? client.select(source === "doctor" ? "doctor_profiles" : "patient_profiles", { id: `eq.${userId}`, limit: "1" }).catch(() => []) : Promise.resolve([]),
    userId ? ctx.clients.doctor.select("consultation_requests", {
      [source === "doctor" ? "doctor_id" : "patient_id"]: `eq.${userId}`,
      order: "created_at.desc",
      limit: "10"
    }).catch(() => []) : Promise.resolve([]),
    userId && source === "patient" ? ctx.clients.doctor.select("patient_wallet_transactions", { patient_id: `eq.${userId}`, order: "created_at.desc", limit: "12" }).catch(() => []) : Promise.resolve([]),
    ctx.clients.admin.select("admin_support_case_notes", { support_request_id: `eq.${ticketId}`, order: "created_at.desc", limit: "40" }).catch(() => [])
  ]);
  return c.json({
    ticket,
    source_project: source,
    user_profile: userProfileRows[0] ?? null,
    recent_consultations: consultations,
    recent_wallet_transactions: walletTxs,
    case_notes: caseNotes
  });
});
supportRoutes.post("/:source/:id/note", async (c) => {
  const ctx = c.get("adminCtx");
  const source = c.req.param("source");
  const ticketId = c.req.param("id");
  await enforcePermission(ctx, "support.respond", {
    action: "support.add_note",
    moduleKey: "support",
    targetProject: source === "doctor" ? "doctor" : "patient",
    targetId: ticketId
  });
  if (source !== "patient" && source !== "doctor") {
    return c.json({ error: "source must be 'patient' or 'doctor'." }, 400);
  }
  const body = await c.req.json().catch(() => ({}));
  const note = (body.internal_note ?? "").trim();
  if (note.length < 3) {
    return c.json({ error: "internal_note (>= 3 chars) is required." }, 400);
  }
  const inserted = await ctx.clients.admin.insert("admin_support_case_notes", {
    source_project: source,
    support_request_id: ticketId,
    priority: body.priority ?? "normal",
    escalation_status: body.escalation_status ?? "none",
    assigned_to: ctx.identity.admin.id,
    internal_note: note,
    created_by: ctx.identity.admin.id
  });
  if (body.ticket_status) {
    const client = source === "doctor" ? ctx.clients.doctor : ctx.clients.patient;
    const updatedTickets = await client.update(
      "support_requests",
      { id: `eq.${ticketId}` },
      { status: body.ticket_status }
    ).catch(() => []);
    const row = updatedTickets[0];
    const targetUserId = row?.patient_id ?? row?.doctor_id ?? row?.user_id;
    if (targetUserId) {
      await sendAdminFcmPush(ctx.env, ctx.clients, {
        appTarget: source === "doctor" ? "medlive_doctor" : "medlive_patient",
        userIds: [String(targetUserId)],
        notificationType: "support_update",
        title: "Medlive Support Ticket Updated",
        body: `Your support request${row?.subject ? ` ("${String(row.subject).slice(0, 60)}")` : ""} is now ${body.ticket_status}.`,
        data: {
          ticket_id: ticketId,
          status: body.ticket_status,
          deep_link: source === "doctor" ? "doctor_profile" : "profile"
        }
      }).catch(() => void 0);
    }
  }
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "support.case_note_added",
    moduleKey: "support",
    targetProject: source,
    targetId: ticketId,
    newValue: { priority: body.priority, escalation_status: body.escalation_status, ticket_status: body.ticket_status },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, note: inserted[0] ?? null }, 201);
});
analyticsRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "analytics.view", { action: "analytics.view", moduleKey: "analytics" });
  const { patient, doctor } = ctx.clients;
  const [patients, doctors, consultations, prescriptions, aiLogs, walkDaily] = await Promise.all([
    patient.select("patient_profiles", { select: "id,created_at", order: "created_at.desc", limit: "250" }).catch(() => []),
    doctor.select("doctor_profiles", { select: "id,verification_status,created_at", limit: "250" }).catch(() => []),
    doctor.select("consultation_requests", { select: "id,status,patient_price_paise,platform_fee_paise,specialty,created_at", order: "created_at.desc", limit: "250" }).catch(() => []),
    doctor.select("prescriptions", { select: "id,created_at", limit: "250" }).catch(() => []),
    patient.select("carecore_ai_logs", { select: "id,urgency_level,created_at", limit: "250" }).catch(() => []),
    patient.select("patient_walk_daily_logs", { select: "activity_date,steps,coins_awarded", order: "activity_date.desc", limit: "250" }).catch(() => [])
  ]);
  const byDay = {};
  const bySpecialty = {};
  for (const row of consultations) {
    const day = String(row.created_at ?? "").slice(0, 10) || "unknown";
    let bucket = byDay[day];
    if (!bucket) {
      bucket = { date: day, consultations: 0, completed: 0, revenue_paise: 0 };
      byDay[day] = bucket;
    }
    bucket.consultations += 1;
    if (row.status === "completed") {
      bucket.completed += 1;
      bucket.revenue_paise += Number(row.platform_fee_paise ?? row.patient_price_paise ?? 0);
    }
    const spec = String(row.specialty ?? "General Medicine");
    bySpecialty[spec] = (bySpecialty[spec] ?? 0) + 1;
  }
  return c.json({
    funnel: {
      total_patients: patients.length,
      total_doctors: doctors.length,
      verified_doctors: doctors.filter((d) => d.verification_status === "verified").length,
      total_consultations: consultations.length,
      completed_consultations: consultations.filter((r) => r.status === "completed").length,
      prescriptions_issued: prescriptions.length,
      carecore_ai_queries: aiLogs.length,
      walk_earn_steps_sampled: walkDaily.reduce((s, d) => s + Number(d.steps ?? 0), 0)
    },
    daily_series: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
    by_specialty: bySpecialty
  });
});
analyticsRoutes.get("/export", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "analytics.export", { action: "analytics.export_report", moduleKey: "analytics" });
  const format = (c.req.query("format") ?? "json").toLowerCase();
  const rows = await ctx.clients.doctor.select(
    "consultation_requests",
    {
      select: "id,status,request_type,specialty,patient_price_paise,platform_fee_paise,created_at",
      order: "created_at.desc",
      limit: "500"
    }
  ).catch(() => []);
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `analytics.export_${format}`,
    moduleKey: "analytics",
    targetProject: "doctor",
    newValue: { row_count: rows.length, format },
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  if (format === "csv") {
    const header = "id,status,request_type,specialty,patient_price_paise,platform_fee_paise,created_at";
    const lines = rows.map(
      (r) => [r.id, r.status, r.request_type ?? "", (r.specialty ?? "").replace(/,/g, " "), r.patient_price_paise ?? 0, r.platform_fee_paise ?? 0, r.created_at].join(",")
    );
    return new Response([header, ...lines].join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="medlive-consultations-export.csv"'
      }
    });
  }
  return c.json({ exported_at: (/* @__PURE__ */ new Date()).toISOString(), rows });
});
async function syncAppConfigToDoctor(ctx, appTarget, config2) {
  let preservedNotifications;
  if (ctx.clients.doctor.select) {
    const existingRows = await ctx.clients.doctor.select("app_remote_configs", {
      app_target: `eq.${appTarget}`,
      select: "config",
      limit: "1"
    }).catch(() => []);
    preservedNotifications = existingRows[0]?.config?.recent_notifications;
  }
  const mergedConfig = Array.isArray(preservedNotifications) ? { recent_notifications: preservedNotifications, ...config2 } : config2;
  await ctx.clients.doctor.upsert(
    "app_remote_configs",
    {
      app_target: appTarget,
      config: mergedConfig,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    },
    "app_target"
  ).catch(() => []);
}
__name(syncAppConfigToDoctor, "syncAppConfigToDoctor");
configRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "config.view", { action: "config.view", moduleKey: "app_config" });
  const versions2 = await ctx.clients.admin.select("admin_app_configs", {
    select: "*",
    order: "version_num.desc",
    limit: "40"
  }).catch(() => []);
  return c.json({
    medlive_patient: versions2.filter((v) => v.app_target === "medlive_patient"),
    medlive_doctor: versions2.filter((v) => v.app_target === "medlive_doctor")
  });
});
configRoutes.post("/update", async (c) => {
  const ctx = c.get("adminCtx");
  const body = await c.req.json().catch(() => ({}));
  if (body.app_target !== "medlive_patient" && body.app_target !== "medlive_doctor") {
    return c.json({ error: "app_target must be 'medlive_patient' or 'medlive_doctor'." }, 400);
  }
  const summary = (body.change_summary ?? "").trim();
  if (summary.length < 5 || !body.config) {
    return c.json({ error: "config object and change_summary (>= 5 chars) are required." }, 400);
  }
  const existing = await ctx.clients.admin.select(
    "admin_app_configs",
    { app_target: `eq.${body.app_target}`, order: "version_num.desc", limit: "5" }
  );
  const active = existing.find((r) => r.is_active) ?? existing[0];
  const touchesPricing = Boolean(body.includes_pricing_change) || JSON.stringify(active?.config?.consultation_fee_paise) !== JSON.stringify(body.config.consultation_fee_paise) || JSON.stringify(active?.config?.doctor_payout_pct) !== JSON.stringify(body.config.doctor_payout_pct);
  if (touchesPricing) {
    await enforcePermission(ctx, "config.pricing_change", {
      action: "config.pricing_change_request",
      moduleKey: "app_config",
      targetProject: "admin",
      targetId: body.app_target
    });
    const approval = await createApprovalRequest(ctx, {
      actionKey: "config.pricing_change",
      moduleKey: "app_config",
      targetProject: "admin",
      targetId: body.app_target,
      summary: `Pricing/fee config change on ${body.app_target}: ${summary}`,
      reason: summary,
      previousState: active?.config ?? null,
      payload: { app_target: body.app_target, config: body.config, change_summary: summary }
    });
    return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
  }
  await enforcePermission(ctx, "config.update", {
    action: "config.update",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: body.app_target
  });
  const nextVersion = (existing[0]?.version_num ?? 0) + 1;
  await ctx.clients.admin.update("admin_app_configs", { app_target: `eq.${body.app_target}`, is_active: "eq.true" }, { is_active: false });
  const inserted = await ctx.clients.admin.insert("admin_app_configs", {
    app_target: body.app_target,
    version_num: nextVersion,
    config: body.config,
    is_active: true,
    change_summary: summary,
    created_by: ctx.identity.admin.id
  });
  await syncAppConfigToDoctor(ctx, body.app_target, body.config);
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "config.version_published",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: `${body.app_target}@v${nextVersion}`,
    previousValue: active?.config ?? null,
    newValue: body.config,
    reason: summary,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, version: inserted[0] ?? null });
});
configRoutes.post("/rollback", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "config.update", { action: "config.rollback", moduleKey: "app_config", targetProject: "admin" });
  const body = await c.req.json().catch(() => ({}));
  if (!body.app_target || !body.version_num || (body.reason ?? "").trim().length < 4) {
    return c.json({ error: "app_target, version_num and reason are required." }, 400);
  }
  await ctx.clients.admin.update("admin_app_configs", { app_target: `eq.${body.app_target}` }, { is_active: false });
  const updated = await ctx.clients.admin.update(
    "admin_app_configs",
    { app_target: `eq.${body.app_target}`, version_num: `eq.${body.version_num}` },
    { is_active: true }
  );
  if (updated[0]?.config && typeof updated[0].config === "object") {
    await syncAppConfigToDoctor(ctx, body.app_target, updated[0].config);
  }
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "config.rollback_executed",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: `${body.app_target}@v${body.version_num}`,
    reason: body.reason ?? null,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, active: updated[0] ?? null });
});
infraRoutes.get("/health", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "infra.view", { action: "infra.health_view", moduleKey: "infrastructure" });
  const [adminHealth, patientHealth, doctorHealth, authHealth, incidents] = await Promise.all([
    ctx.clients.admin.ping(),
    ctx.clients.patient.ping(),
    ctx.clients.doctor.ping(),
    ctx.clients.admin.pingAuth(),
    ctx.clients.admin.select("admin_incidents", { select: "*", order: "created_at.desc", limit: "30" }).catch(() => [])
  ]);
  const r2Configured = Boolean(ctx.env.R2_BUCKET_NAME && ctx.env.R2_ACCOUNT_ID && ctx.env.R2_ACCESS_KEY_ID);
  return c.json({
    checked_at: (/* @__PURE__ */ new Date()).toISOString(),
    environment: ctx.env.ENVIRONMENT,
    services: [
      { id: "supabase_admin", name: "Admin Control Plane Database", ...adminHealth, ok: adminHealth.healthy },
      { id: "supabase_patient", name: "Medlive Patient Database", ...patientHealth, ok: patientHealth.healthy },
      { id: "supabase_doctor", name: "Medlive Doctor Database", ...doctorHealth, ok: doctorHealth.healthy },
      { id: "supabase_auth", name: "Admin Email & Password Authentication", ...authHealth, ok: authHealth.healthy },
      {
        id: "cloudflare_access",
        name: "Cloudflare Access & Biometric MFA",
        configured: Boolean(ctx.env.CF_ACCESS_TEAM_DOMAIN && ctx.env.CF_ACCESS_AUD),
        ok: Boolean(ctx.claims.mfaVerified),
        latencyMs: null,
        detail: ctx.claims.mfaVerified ? "Signed Access assertion verified. Biometric MFA evidence present for this request." : "No verified biometric MFA evidence on this request."
      },
      {
        id: "r2_private_files",
        name: "Cloudflare R2 Private Files",
        configured: r2Configured,
        ok: r2Configured ? null : false,
        latencyMs: null,
        detail: r2Configured ? "Credentials are configured, but a read-only bucket probe is not yet wired." : "R2 bucket, account, or access-key configuration is missing. Storage health is not verified."
      }
    ],
    secret_readiness: [
      { key: "ADMIN_SUPABASE_SERVICE_ROLE_KEY", configured: Boolean(ctx.env.ADMIN_SUPABASE_SERVICE_ROLE_KEY) },
      { key: "PATIENT_SUPABASE_SERVICE_ROLE_KEY", configured: Boolean(ctx.env.PATIENT_SUPABASE_SERVICE_ROLE_KEY) },
      { key: "DOCTOR_SUPABASE_SERVICE_ROLE_KEY", configured: Boolean(ctx.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY) },
      { key: "CF_ACCESS_TEAM_DOMAIN", configured: Boolean(ctx.env.CF_ACCESS_TEAM_DOMAIN) },
      { key: "CF_ACCESS_AUD", configured: Boolean(ctx.env.CF_ACCESS_AUD) },
      { key: "PAYMENT_PROVIDER_WEBHOOK_SECRET", configured: Boolean(ctx.env.PAYMENT_PROVIDER_WEBHOOK_SECRET) }
    ],
    incidents
  });
});
infraRoutes.post("/incidents", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "infra.view", { action: "infra.incident_create", moduleKey: "infrastructure", targetProject: "system" });
  const body = await c.req.json().catch(() => ({}));
  const title2 = (body.title ?? "").trim();
  const detail = (body.detail ?? "").trim();
  const component = (body.component ?? "").trim();
  if (!component || title2.length < 4 || detail.length < 4) {
    return c.json({ error: "component, title and detail are required." }, 400);
  }
  const inserted = await ctx.clients.admin.insert("admin_incidents", {
    severity: body.severity ?? "warning",
    component,
    title: title2,
    detail,
    status: "open"
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "infra.incident_reported",
    moduleKey: "infrastructure",
    targetProject: "system",
    newValue: { severity: body.severity ?? "warning", component, title: title2 },
    reason: detail,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, incident: inserted[0] ?? null }, 201);
});
infraRoutes.post("/incidents/:id/ack", async (c) => {
  const ctx = c.get("adminCtx");
  const incidentId = c.req.param("id");
  await enforcePermission(ctx, "infra.view", { action: "infra.incident_ack", moduleKey: "infrastructure", targetId: incidentId });
  const body = await c.req.json().catch(() => ({}));
  const nextStatus = body.status === "resolved" ? "resolved" : "acknowledged";
  await ctx.clients.admin.update("admin_incidents", { id: `eq.${incidentId}` }, {
    status: nextStatus,
    acknowledged_by: ctx.identity.admin.id,
    resolved_at: nextStatus === "resolved" ? (/* @__PURE__ */ new Date()).toISOString() : null
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `infra.incident_${nextStatus}`,
    moduleKey: "infrastructure",
    targetProject: "system",
    targetId: incidentId,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, id: incidentId, status: nextStatus });
});
securityRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  const canTeam = ctx.identity.effectivePermissions.includes("security.team_manage");
  const canApprovals = ctx.identity.effectivePermissions.includes("security.approvals_review");
  if (!canTeam && !canApprovals) {
    await enforcePermission(ctx, "security.approvals_review", { action: "security.view", moduleKey: "security" });
  }
  const { admin } = ctx.clients;
  const [users, invitations, sessions, approvals, overrides] = await Promise.all([
    admin.select("admin_users", {
      select: "id,email,full_name,role_key,status,passkey_enrolled,mfa_enforced,access_expires_at,session_revoked_at,last_login_at,last_mfa_at,created_at",
      order: "created_at.desc",
      limit: "100"
    }).catch(() => []),
    admin.select("admin_invitations", { select: "id,email,full_name,role_key,status,expires_at,accepted_at,created_at", order: "created_at.desc", limit: "50" }).catch(() => []),
    admin.select("admin_sessions", {
      select: "id,admin_user_id,device_label,auth_method,ip_address,mfa_verified_at,expires_at,revoked_at,created_at",
      order: "created_at.desc",
      limit: "100"
    }).catch(() => []),
    admin.select("admin_approval_requests", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_user_permission_overrides", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => [])
  ]);
  return c.json({
    roles: ADMIN_ROLES,
    permissions: PERMISSION_CATALOG,
    admin_users: users,
    invitations,
    sessions,
    approvals,
    overrides
  });
});
securityRoutes.post("/invite", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "security.team_manage", { action: "security.invite_admin", moduleKey: "security", targetProject: "admin" });
  const body = await c.req.json().catch(() => ({}));
  const email = (body.email ?? "").trim().toLowerCase();
  const fullName = (body.full_name ?? "").trim();
  const roleKey = body.role_key;
  const selectedRole = ADMIN_ROLES.find((role) => role.key === roleKey);
  const [emailLocalPart, emailDomain] = email.split("@");
  const validEmail = Boolean(
    emailLocalPart && emailDomain && emailDomain.includes(".") && !email.includes(" ")
  );
  if (!validEmail || fullName.length < 2 || fullName.length > 120 || !selectedRole) {
    return c.json({ error: "Valid email, full name (2 to 120 characters), and an existing role are required." }, 400);
  }
  if (roleKey === "owner_root") {
    return c.json({ error: "Owner / Root Admin is reserved for the original system owner and cannot be assigned to staff." }, 403);
  }
  if (selectedRole.privileged && ctx.identity.admin.role_key !== "owner_root") {
    return c.json({ error: "Only the Owner / Root Admin can invite staff into privileged roles." }, 403);
  }
  const existingUsers = await ctx.clients.admin.select("admin_users", { email: `eq.${email}`, limit: "1" });
  if (existingUsers.length) {
    return c.json({ error: `An admin account for ${email} already exists (${existingUsers[0]?.status ?? "unknown"}). Revoke or resolve that account before sending another invitation.` }, 409);
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1e3).toISOString();
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const rawToken = Array.from(tokenBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
  const tokenHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const [adminUser] = await ctx.clients.admin.insert("admin_users", {
    email,
    full_name: fullName,
    role_key: roleKey,
    status: "invited",
    invited_by: ctx.identity.admin.id,
    passkey_enrolled: false,
    mfa_enforced: true
  });
  if (!adminUser)
    return c.json({ error: "Could not create the invited admin record." }, 500);
  let inviteId = null;
  try {
    const [invite] = await ctx.clients.admin.insert("admin_invitations", {
      email,
      full_name: fullName,
      role_key: roleKey,
      token_hash: tokenHash,
      invited_by: ctx.identity.admin.id,
      status: "pending",
      expires_at: expiresAt
    });
    inviteId = invite?.id ?? null;
    if (!inviteId)
      throw new Error("Could not create the one-time invitation record.");
    const redirectTo = `https://admin.skmohammadali.in/?invite_token=${encodeURIComponent(rawToken)}`;
    await ctx.clients.admin.inviteAuthUserByEmail(email, { full_name: fullName, role_key: roleKey }, redirectTo);
  } catch (error3) {
    if (inviteId)
      await ctx.clients.admin.delete("admin_invitations", { id: `eq.${inviteId}` }).catch(() => void 0);
    await ctx.clients.admin.delete("admin_users", { id: `eq.${adminUser.id}` }).catch(() => void 0);
    console.error("Medlive admin invitation failed:", error3);
    return c.json({ error: "The staff invitation email could not be sent. Check the Admin Supabase Auth email provider and redirect URL configuration, then try again." }, 502);
  }
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "security.admin_invited",
    moduleKey: "security",
    targetProject: "admin",
    targetId: email,
    newValue: { email, full_name: fullName, role_key: roleKey, status: "invited" },
    reason: "Staff invitation email sent through Supabase Auth",
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, invitation_sent: true, email, role_key: roleKey, expires_at: expiresAt }, 201);
});
securityRoutes.post("/invitations/accept", async (c) => {
  const ctx = c.get("adminCtx");
  if (!ctx.claims.mfaVerified || !ctx.claims.accessSub) {
    return c.json({ error: "Complete Cloudflare biometric verification before activating this admin account." }, 403);
  }
  const body = await c.req.json().catch(() => ({}));
  const rawToken = (body.token ?? "").trim();
  if (rawToken.length < 16) {
    return c.json({ error: "A valid invitation token is required." }, 400);
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
  const tokenHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const claimedInvites = await ctx.clients.admin.update(
    "admin_invitations",
    {
      email: `eq.${ctx.claims.email}`,
      token_hash: `eq.${tokenHash}`,
      status: "eq.pending",
      expires_at: `gt.${nowIso}`
    },
    {
      status: "accepted",
      accepted_at: nowIso
    }
  );
  const invite = claimedInvites[0];
  if (!invite) {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "security.invitation_accept_denied",
      moduleKey: "security",
      targetProject: "admin",
      targetId: ctx.claims.email,
      ipAddress: ctx.ipAddress,
      result: "denied",
      errorDetail: "Invalid, expired, or mismatched invitation token"
    });
    return c.json({ error: "Invalid, expired, or mismatched invitation token." }, 403);
  }
  const activated = await ctx.clients.admin.update("admin_users", { email: `eq.${ctx.claims.email}` }, {
    role_key: invite.role_key,
    full_name: invite.full_name,
    status: "active",
    cf_access_sub: ctx.claims.accessSub,
    passkey_enrolled: ctx.claims.mfaVerified,
    mfa_enforced: true,
    last_login_at: nowIso,
    last_mfa_at: nowIso
  });
  await recordAuditLog(ctx.clients, {
    admin: { ...ctx.identity.admin, role_key: invite.role_key },
    action: "security.invitation_accepted",
    moduleKey: "security",
    targetProject: "admin",
    targetId: ctx.claims.email,
    newValue: { status: "active", role_key: invite.role_key },
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, admin_user: activated[0] ?? null });
});
securityRoutes.post("/users/:id/role-propose", async (c) => {
  const ctx = c.get("adminCtx");
  const targetAdminId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.role_change_request",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId
  });
  const body = await c.req.json().catch(() => ({}));
  const reason = (body.reason ?? "").trim();
  if (!ADMIN_ROLES.some((role) => role.key === body.new_role_key) || body.new_role_key === "owner_root" || reason.length < 5) {
    return c.json({ error: "Choose an existing staff role other than owner_root and provide a reason of at least 5 characters." }, 400);
  }
  const approval = await createApprovalRequest(ctx, {
    actionKey: "security.team_manage",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
    summary: `Assign role '${body.new_role_key}' to admin ${targetAdminId.slice(0, 8)}`,
    reason,
    payload: { target_admin_id: targetAdminId, new_role_key: body.new_role_key, status: body.status ?? "active" }
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});
securityRoutes.post("/users/:id/override-propose", async (c) => {
  const ctx = c.get("adminCtx");
  const targetAdminId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.override_request",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId
  });
  const body = await c.req.json().catch(() => ({}));
  const reason = (body.reason ?? "").trim();
  if (!body.permission_key || body.effect !== "allow" && body.effect !== "deny" || reason.length < 4) {
    return c.json({ error: "permission_key, effect ('allow' | 'deny'), and reason are required." }, 400);
  }
  const expiresAt = body.expires_hours && Number(body.expires_hours) > 0 ? new Date(Date.now() + Number(body.expires_hours) * 3600 * 1e3).toISOString() : null;
  const approval = await createApprovalRequest(ctx, {
    actionKey: "security.override_manage",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
    summary: `Grant '${body.effect}' override for '${body.permission_key}' on admin ${targetAdminId.slice(0, 8)}`,
    reason,
    payload: {
      target_admin_id: targetAdminId,
      permission_key: body.permission_key,
      effect: body.effect,
      expires_at: expiresAt,
      reason
    }
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});
securityRoutes.post("/sessions/:id/revoke", async (c) => {
  const ctx = c.get("adminCtx");
  const sessionId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.revoke_single_session",
    moduleKey: "security",
    targetProject: "admin",
    targetId: sessionId
  });
  const rows = await ctx.clients.admin.select(
    "admin_sessions",
    { id: `eq.${sessionId}`, select: "id,admin_user_id,revoked_at", limit: "1" }
  );
  const session = rows[0];
  if (!session)
    return c.json({ error: "Administrator session not found." }, 404);
  if (session.revoked_at)
    return c.json({ error: "This session has already been revoked." }, 409);
  const revokedAt = (/* @__PURE__ */ new Date()).toISOString();
  const updated = await ctx.clients.admin.update("admin_sessions", { id: `eq.${sessionId}`, revoked_at: "is.null" }, {
    revoked_at: revokedAt
  });
  if (!updated.length)
    return c.json({ error: "Session state changed before revocation. Refresh the session list." }, 409);
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "security.single_session_revoked",
    moduleKey: "security",
    targetProject: "admin",
    targetId: sessionId,
    newValue: { admin_user_id: session.admin_user_id, revoked_at: revokedAt },
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, session_id: sessionId, revoked_at: revokedAt });
});
securityRoutes.post("/users/:id/revoke-sessions", async (c) => {
  const ctx = c.get("adminCtx");
  const targetAdminId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.revoke_sessions",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId
  });
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await Promise.all([
    ctx.clients.admin.update("admin_users", { id: `eq.${targetAdminId}` }, { session_revoked_at: nowIso }),
    ctx.clients.admin.update("admin_sessions", { admin_user_id: `eq.${targetAdminId}`, revoked_at: "is.null" }, { revoked_at: nowIso })
  ]);
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "security.sessions_revoked",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
    ipAddress: ctx.ipAddress,
    result: "success"
  });
  return c.json({ ok: true, revoked_at: nowIso });
});
async function executeApprovedAction(ctx, approval) {
  const p = approval.payload;
  switch (approval.action_key) {
    case "patients.delete": {
      const pid2 = String(p.patient_id ?? approval.target_id);
      const pidEq = `eq.${pid2}`;
      await ctx.clients.patient.delete("support_requests", { user_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("carecore_ai_logs", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_walk_daily_logs", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_walk_transactions", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_walk_withdrawals", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_walk_balances", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_favorite_doctors", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_health_records", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_consent_events", { patient_id: pidEq }).catch(() => void 0);
      await ctx.clients.patient.delete("patient_profiles", { id: pidEq });
      await ctx.clients.patient.deleteAuthUser(pid2);
      await ctx.clients.admin.upsert(
        "admin_account_restrictions",
        {
          target_project: "patient",
          user_id: pid2,
          status: "suspended",
          reason: `Permanent account erasure (${approval.id})`,
          updated_by: ctx.identity.admin.id,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        },
        "target_project,user_id"
      );
      return { erased_patient_id: pid2, auth_deleted: true };
    }
    case "finance.ledger_adjust": {
      const ledgerType = String(p.ledger_type);
      const targetId = String(p.target_id);
      const signedPaise = Number(p.signed_amount_paise);
      if (ledgerType === "patient_wallet") {
        const wallets = await ctx.clients.doctor.select("patient_wallets", {
          patient_id: `eq.${targetId}`,
          limit: "1"
        });
        const currentBal = Number(wallets[0]?.balance_paise ?? 0);
        const nextBal = currentBal + signedPaise;
        if (nextBal < 0) {
          throw new AuthorizationError(409, "Adjustment rejected at execution: patient wallet balance cannot go negative.");
        }
        if (wallets.length === 0) {
          await ctx.clients.doctor.insert("patient_wallets", { patient_id: targetId, balance_paise: nextBal });
        } else {
          await ctx.clients.doctor.update("patient_wallets", { patient_id: `eq.${targetId}` }, { balance_paise: nextBal });
        }
        await ctx.clients.doctor.insert("patient_wallet_transactions", {
          patient_id: targetId,
          entry_type: "adjustment",
          amount_paise: signedPaise,
          balance_after_paise: nextBal,
          description: `Admin adjustment (${approval.id.slice(0, 8)}): ${approval.reason}`
        });
        return { ledger_type: "patient_wallet", previous_balance_paise: currentBal, balance_after_paise: nextBal };
      }
      await ctx.clients.doctor.insert("doctor_ledger_entries", {
        doctor_id: targetId,
        entry_type: "adjustment",
        amount_paise: signedPaise,
        description: `Admin adjustment (${approval.id.slice(0, 8)}): ${approval.reason}`
      });
      return { ledger_type: "doctor_ledger", doctor_id: targetId, amount_paise: signedPaise };
    }
    case "finance.payout_approve": {
      const source = String(p.payout_source ?? "doctor_withdrawal");
      const payoutId = String(p.payout_id ?? approval.target_id);
      const decision = String(p.decision);
      const nextStatus = decision === "approve" ? "approved" : "rejected";
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      if (source === "walk_withdrawal") {
        const updatedWalk = await ctx.clients.patient.update("patient_walk_withdrawals", { id: `eq.${payoutId}` }, {
          status: nextStatus
        });
        const targetPatientId = updatedWalk[0]?.user_id ?? updatedWalk[0]?.patient_id;
        if (targetPatientId) {
          await sendAdminFcmPush(ctx.env, ctx.clients, {
            appTarget: "medlive_patient",
            userIds: [String(targetPatientId)],
            notificationType: "withdrawal_update",
            title: decision === "approve" ? "Walk & Earn Payout Approved" : "Walk & Earn Payout Update",
            body: decision === "approve" ? "Your Walk & Earn withdrawal request has been approved for settlement." : `Your Walk & Earn withdrawal request was declined: ${approval.reason}`,
            data: { withdrawal_id: payoutId, status: nextStatus }
          }).catch(() => void 0);
        }
      } else {
        const updatedDoc = await ctx.clients.doctor.update("doctor_withdrawal_requests", { id: `eq.${payoutId}` }, {
          status: nextStatus,
          reviewed_at: nowIso,
          processed_at: decision === "approve" ? nowIso : null,
          admin_note: approval.reason,
          transfer_reference: p.transfer_reference ?? null
        });
        if (updatedDoc[0]?.doctor_id) {
          const amountText = updatedDoc[0].amount_paise ? `\u20B9${(Number(updatedDoc[0].amount_paise) / 100).toFixed(2)} ` : "";
          await sendAdminFcmPush(ctx.env, ctx.clients, {
            appTarget: "medlive_doctor",
            userIds: [String(updatedDoc[0].doctor_id)],
            notificationType: "withdrawal_update",
            title: decision === "approve" ? "Doctor Payout Approved" : "Withdrawal Request Declined",
            body: decision === "approve" ? `Your ${amountText}doctor payout was approved${p.transfer_reference ? ` (Ref: ${String(p.transfer_reference)})` : ""}.` : `Your ${amountText}withdrawal request was declined: ${approval.reason}`,
            data: { withdrawal_id: payoutId, status: nextStatus }
          }).catch(() => void 0);
        }
      }
      return { payout_id: payoutId, status: nextStatus };
    }
    case "walk.config_change": {
      const latest = await ctx.clients.admin.select("admin_walk_reward_configs", {
        select: "version_num",
        order: "version_num.desc",
        limit: "1"
      });
      const nextVer = (latest[0]?.version_num ?? 0) + 1;
      await ctx.clients.admin.update("admin_walk_reward_configs", { is_active: "eq.true" }, { is_active: false });
      await ctx.clients.admin.insert("admin_walk_reward_configs", {
        version_num: nextVer,
        coins_per_1000_steps: Number(p.coins_per_1000_steps ?? 20),
        paise_per_coin: Number(p.paise_per_coin ?? 10),
        daily_step_cap: Number(p.daily_step_cap ?? 3e4),
        min_wallet_redeem_coins: Number(p.min_wallet_redeem_coins ?? 50),
        min_payout_withdraw_coins: Number(p.min_payout_withdraw_coins ?? 200),
        is_campaign_paused: Boolean(p.is_campaign_paused),
        is_active: true,
        change_reason: String(p.change_reason ?? approval.reason),
        approval_id: approval.id,
        created_by: approval.requested_by
      });
      return { walk_config_version: nextVer };
    }
    case "ai.config_change": {
      if (p.rollback_version_num) {
        await ctx.clients.admin.update("admin_ai_prompt_versions", { is_active: "eq.true" }, { is_active: false });
        await ctx.clients.admin.update("admin_ai_prompt_versions", { version_num: `eq.${p.rollback_version_num}` }, { is_active: true });
        return { rolled_back_to_version: p.rollback_version_num };
      }
      const latest = await ctx.clients.admin.select("admin_ai_prompt_versions", {
        select: "version_num",
        order: "version_num.desc",
        limit: "1"
      });
      const nextVer = (latest[0]?.version_num ?? 0) + 1;
      await ctx.clients.admin.update("admin_ai_prompt_versions", { is_active: "eq.true" }, { is_active: false });
      await ctx.clients.admin.insert("admin_ai_prompt_versions", {
        version_num: nextVer,
        model_name: String(p.model_name ?? "gemini-2.5-flash"),
        system_prompt: String(p.system_prompt ?? ""),
        rate_limit_per_hour: Number(p.rate_limit_per_hour ?? 30),
        is_paused: Boolean(p.is_paused),
        is_active: true,
        change_note: String(p.change_note ?? approval.reason),
        approval_id: approval.id,
        created_by: approval.requested_by
      });
      return { ai_prompt_version: nextVer };
    }
    case "config.pricing_change": {
      const appTarget = String(p.app_target);
      const latest = await ctx.clients.admin.select("admin_app_configs", {
        app_target: `eq.${appTarget}`,
        select: "version_num",
        order: "version_num.desc",
        limit: "1"
      });
      const nextVer = (latest[0]?.version_num ?? 0) + 1;
      await ctx.clients.admin.update("admin_app_configs", { app_target: `eq.${appTarget}`, is_active: "eq.true" }, { is_active: false });
      await ctx.clients.admin.insert("admin_app_configs", {
        app_target: appTarget,
        version_num: nextVer,
        config: p.config ?? {},
        is_active: true,
        change_summary: String(p.change_summary ?? approval.reason),
        approval_id: approval.id,
        created_by: approval.requested_by
      });
      await syncAppConfigToDoctor(ctx, appTarget, p.config ?? {});
      return { app_target: appTarget, version_num: nextVer };
    }
    case "security.team_manage": {
      const targetAdminId = String(p.target_admin_id ?? approval.target_id);
      const nextRoleKey = String(p.new_role_key);
      if (!ADMIN_ROLES.some((role) => role.key === nextRoleKey) || nextRoleKey === "owner_root") {
        throw new Error("Approved staff role is invalid. owner_root cannot be assigned through the staff role workflow.");
      }
      await ctx.clients.admin.update("admin_users", { id: `eq.${targetAdminId}` }, {
        role_key: nextRoleKey,
        status: String(p.status ?? "active"),
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      return { target_admin_id: targetAdminId, role_key: p.new_role_key };
    }
    case "security.override_manage": {
      const targetAdminId = String(p.target_admin_id ?? approval.target_id);
      await ctx.clients.admin.upsert(
        "admin_user_permission_overrides",
        {
          admin_user_id: targetAdminId,
          permission_key: String(p.permission_key),
          effect: String(p.effect),
          reason: String(p.reason ?? approval.reason),
          granted_by: ctx.identity.admin.id,
          expires_at: p.expires_at ?? null
        },
        "admin_user_id,permission_key"
      );
      return { target_admin_id: targetAdminId, permission_key: p.permission_key, effect: p.effect, expires_at: p.expires_at ?? null };
    }
    case "records.export_sensitive": {
      return { export_authorized_for_patient: String(p.patient_id ?? approval.target_id), authorized_at: (/* @__PURE__ */ new Date()).toISOString() };
    }
    default:
      return { executed: true };
  }
}
__name(executeApprovedAction, "executeApprovedAction");
securityRoutes.post("/approvals/:id/decide", async (c) => {
  const ctx = c.get("adminCtx");
  const approvalId = c.req.param("id");
  await enforcePermission(ctx, "security.approvals_review", {
    action: "security.approval_decide",
    moduleKey: "security",
    targetProject: "admin",
    targetId: approvalId
  });
  const body = await c.req.json().catch(() => ({}));
  if (body.decision !== "approve" && body.decision !== "reject") {
    return c.json({ error: "decision must be 'approve' or 'reject'." }, 400);
  }
  const rows = await ctx.clients.admin.select("admin_approval_requests", {
    id: `eq.${approvalId}`,
    limit: "1"
  });
  const approval = rows[0];
  if (!approval) {
    return c.json({ error: "Approval request not found." }, 404);
  }
  assertCanDecideApproval(approval, ctx.identity.admin.id);
  const actionPerm = approval.action_key;
  if (ctx.identity.admin.role_key !== "owner_root" && !ctx.identity.effectivePermissions.includes(actionPerm) && approval.action_key !== "security.team_manage" && approval.action_key !== "security.override_manage") {
    throw new AuthorizationError(403, `Co-approver requires domain permission '${actionPerm}' or Owner / Root authority.`);
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const noteClean = (body.note ?? "").trim() || null;
  const claimedRows = await ctx.clients.admin.update(
    "admin_approval_requests",
    {
      id: `eq.${approvalId}`,
      status: "eq.pending",
      requested_by: `neq.${ctx.identity.admin.id}`
    },
    {
      status: body.decision === "approve" ? "approved" : "rejected",
      approved_by: ctx.identity.admin.id,
      decision_note: noteClean,
      decided_at: nowIso
    }
  );
  const claimed = claimedRows[0];
  if (!claimed) {
    return c.json(
      { error: "Approval request could not be claimed: it may have already been decided concurrently or was requested by you." },
      409
    );
  }
  if (body.decision === "reject") {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: `${claimed.action_key}.rejected`,
      moduleKey: "security",
      targetProject: claimed.target_project,
      targetId: claimed.target_id,
      reason: noteClean,
      approvalId: claimed.id,
      ipAddress: ctx.ipAddress,
      result: "success"
    });
    return c.json({ ok: true, status: "rejected" });
  }
  try {
    const executionResult = await executeApprovedAction(ctx, claimed);
    await ctx.clients.admin.update("admin_approval_requests", { id: `eq.${approvalId}`, status: "eq.approved" }, {
      status: "executed",
      execution_result: executionResult,
      executed_at: (/* @__PURE__ */ new Date()).toISOString()
    });
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: `${claimed.action_key}.executed`,
      moduleKey: "security",
      targetProject: claimed.target_project,
      targetId: claimed.target_id,
      previousValue: claimed.previous_state,
      newValue: executionResult,
      reason: body.note ?? claimed.reason,
      approvalId: claimed.id,
      ipAddress: ctx.ipAddress,
      result: "success"
    });
    return c.json({ ok: true, status: "executed", execution_result: executionResult });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Execution error";
    await ctx.clients.admin.update("admin_approval_requests", { id: `eq.${approvalId}` }, {
      status: "failed",
      decision_note: msg
    });
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: `${claimed.action_key}.execution_failed`,
      moduleKey: "security",
      targetProject: claimed.target_project,
      targetId: claimed.target_id,
      approvalId: claimed.id,
      ipAddress: ctx.ipAddress,
      result: "failed",
      errorDetail: msg
    });
    const status = err instanceof AuthorizationError ? err.status : 500;
    return c.json({ error: msg }, status);
  }
});
auditRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "audit.view", { action: "audit.logs_view", moduleKey: "audit" });
  const moduleKey = (c.req.query("module_key") ?? "").trim();
  const result = (c.req.query("result") ?? "").trim();
  const query = {
    select: "*",
    order: "created_at.desc",
    limit: "150"
  };
  if (moduleKey && moduleKey !== "all")
    query.module_key = `eq.${moduleKey}`;
  if (result && result !== "all")
    query.result = `eq.${result}`;
  const logs = await ctx.clients.admin.select("admin_audit_logs", query).catch(() => []);
  return c.json({ logs });
});

// src/index.ts
var app = new Hono3();
function resolveAllowedOrigin(reqOrigin, env2) {
  if (!reqOrigin)
    return null;
  const configured = (env2.ALLOWED_ADMIN_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (configured.includes(reqOrigin)) {
    return reqOrigin;
  }
  const isProd = (env2.ENVIRONMENT ?? "production").toLowerCase() === "production";
  if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqOrigin)) {
    return reqOrigin;
  }
  return null;
}
__name(resolveAllowedOrigin, "resolveAllowedOrigin");
app.use("*", async (c, next) => {
  const origin = resolveAllowedOrigin(c.req.header("Origin"), c.env);
  if (c.req.method === "OPTIONS") {
    const headers = {
      "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Medlive-Dev-Admin-Email",
      "Access-Control-Max-Age": "600",
      Vary: "Origin"
    };
    if (origin) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    return new Response(null, { status: 204, headers });
  }
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  if (origin) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Vary", "Origin");
  }
  const ct = c.res.headers.get("Content-Type") ?? "";
  if (ct.includes("application/json")) {
    try {
      const cloned = c.res.clone();
      const rawJson = await cloned.json();
      const redacted = redactSensitiveValues(rawJson);
      const nextHeaders = new Headers(c.res.headers);
      nextHeaders.delete("Content-Length");
      c.res = new Response(JSON.stringify(redacted), {
        status: c.res.status,
        headers: nextHeaders
      });
    } catch {
    }
  }
});
app.get("/health", (c) => {
  return c.json({
    ok: true,
    service: "medlive-admin-api",
    environment: c.env.ENVIRONMENT ?? "production",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.use("/api/*", async (c, next) => {
  const clients = createProjectClients(c.env);
  const adminCtx = await authenticateAdminRequest(c.req.raw, c.env, clients, {
    allowInvitedUser: c.req.path === "/api/security/invitations/accept"
  });
  c.set("adminCtx", adminCtx);
  await next();
});
app.route("/api", overviewRoutes);
app.route("/api/patients", patientRoutes);
app.route("/api/doctors", doctorRoutes);
app.route("/api/consultations", consultationRoutes);
app.route("/api/finance", financeRoutes);
app.route("/api/walk-earn", walkEarnRoutes);
app.route("/api/records", recordsRoutes);
app.route("/api/carecore-ai", carecoreRoutes);
app.route("/api/communications", commsRoutes);
app.route("/api/support", supportRoutes);
app.route("/api/analytics", analyticsRoutes);
app.route("/api/config", configRoutes);
app.route("/api/infrastructure", infraRoutes);
app.route("/api/security", securityRoutes);
app.route("/api/audit", auditRoutes);
app.onError((err, c) => {
  if (err instanceof AuthorizationError) {
    return c.json(
      {
        error: err.message,
        requires_fresh_mfa: err.status === 428,
        invitation_pending: err.code === "INVITATION_PENDING"
      },
      err.status
    );
  }
  const isProd = (c.env.ENVIRONMENT ?? "production").toLowerCase() === "production";
  const detail = isProd ? "Internal admin authorization service error." : err instanceof Error ? err.message : String(err);
  return c.json({ error: detail }, 500);
});
app.notFound((c) => c.json({ error: "Admin API endpoint not found." }, 404));
var src_default = app;
export {
  src_default as default
};
//# sourceMappingURL=index.js.map
