// @ts-check
/**
 * JSON-RPC over stdio 客户端/服务端双端层。
 *
 * 语义对齐 @agentclientprotocol/sdk 1.4.0 中 ACP 适配器实际用到的子集：
 * createClientApp/createAgentApp、连接与消息分发、session/update 通知转发、
 * session/request_permission 请求转发、子进程退出清理、$/cancel_request。
 * 不移植 SDK 的 zod 参数校验（适配器不依赖其失败行为）。
 */

/** @typedef {Record<string, unknown>} JsonRecord */
/** @typedef {{jsonrpc?: unknown, id?: unknown, method?: unknown, params?: unknown, result?: unknown, error?: unknown}} JsonRpcMessage */

export const PROTOCOL_VERSION = 1;

/**
 * 方法名表（仅收录 ACP 适配器与测试 mock 用到的子集）。
 */
export const methods = {
  agent: {
    initialize: 'initialize',
    session: {
      new: 'session/new',
      load: 'session/load',
      resume: 'session/resume',
      close: 'session/close',
      setConfigOption: 'session/set_config_option',
      prompt: 'session/prompt',
      cancel: 'session/cancel',
    },
  },
  client: {
    session: {
      requestPermission: 'session/request_permission',
      update: 'session/update',
    },
  },
  protocol: {
    cancelRequest: '$/cancel_request',
  },
};

const EMPTY_RESULT_METHODS = new Set([
  'session/load',
  'session/close',
  'session/set_mode',
  'session/delete',
  'authenticate',
  'logout',
]);

/**
 * JSON-RPC 请求错误。
 */
export class RequestError extends Error {
  /**
   * @param {number} code
   * @param {string} message
   * @param {unknown} [data]
   */
  constructor(code, message, data) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
    this.data = data;
  }

  /**
   * @param {unknown} [data]
   * @param {string} [additionalMessage]
   */
  static parseError(data, additionalMessage) {
    return new RequestError(-32700, `Parse error${appendMessage(additionalMessage)}`, data);
  }

  /**
   * @param {unknown} [data]
   * @param {string} [additionalMessage]
   */
  static invalidRequest(data, additionalMessage) {
    return new RequestError(-32600, `Invalid Request${appendMessage(additionalMessage)}`, data);
  }

  /**
   * @param {string} method
   */
  static methodNotFound(method) {
    return new RequestError(-32601, `"Method not found": ${method}`, { method });
  }

  /**
   * @param {unknown} [data]
   * @param {string} [additionalMessage]
   */
  static invalidParams(data, additionalMessage) {
    return new RequestError(-32602, `Invalid params${appendMessage(additionalMessage)}`, data);
  }

  /**
   * @param {unknown} [data]
   * @param {string} [additionalMessage]
   */
  static internalError(data, additionalMessage) {
    return new RequestError(-32603, `Internal error${appendMessage(additionalMessage)}`, data);
  }

  /**
   * @param {unknown} [data]
   * @param {string} [additionalMessage]
   */
  static requestCancelled(data, additionalMessage) {
    return new RequestError(-32800, `Request cancelled${appendMessage(additionalMessage)}`, data);
  }

  /**
   * @param {unknown} [data]
   * @param {string} [additionalMessage]
   */
  static authRequired(data, additionalMessage) {
    return new RequestError(-32000, `Authentication required${appendMessage(additionalMessage)}`, data);
  }

  /**
   * @returns {{code: number, message: string, data?: unknown}}
   */
  toErrorResponse() {
    return { code: this.code, message: this.message, data: this.data };
  }

  /**
   * @returns {{error: {code: number, message: string, data?: unknown}}}
   */
  toResult() {
    return { error: this.toErrorResponse() };
  }
}

/**
 * @param {string | undefined} message
 * @returns {string}
 */
function appendMessage(message) {
  return message ? `: ${message}` : '';
}

/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 处理 handler 抛出的错误 → JSON-RPC error 结果体（对齐 SDK errorToResult）。
 * @param {unknown} error
 */
function errorToResult(error) {
  if (error instanceof RequestError) return error.toResult();
  const details =
    error instanceof Error
      ? error.message
      : isRecord(error) && typeof error.message === 'string'
        ? error.message
        : undefined;
  let data;
  try {
    data = details ? JSON.parse(details) : {};
  } catch {
    data = { details };
  }
  return RequestError.internalError(data).toResult();
}

const newline = 0x0a;

/**
 * 按字节增量切分换行符终止的行（对齐 SDK line-buffer.js）。
 */
class LineBuffer {
  /** @type {Uint8Array[]} */
  #pending = [];

  /**
   * @param {Uint8Array} chunk
   * @returns {Uint8Array[]}
   */
  push(chunk) {
    const lines = [];
    let start = 0;
    let newlineIndex = chunk.indexOf(newline, start);
    while (newlineIndex !== -1) {
      lines.push(this.#takeLine(chunk.subarray(start, newlineIndex)));
      start = newlineIndex + 1;
      newlineIndex = chunk.indexOf(newline, start);
    }
    if (start < chunk.byteLength) {
      this.#pending.push(start === 0 ? chunk : new Uint8Array(chunk.subarray(start)));
    }
    return lines;
  }

  /**
   * @returns {Uint8Array | undefined}
   */
  flush() {
    if (this.#pending.length === 0) return undefined;
    return this.#takeLine(new Uint8Array(0));
  }

  /**
   * @param {Uint8Array} tail
   * @returns {Uint8Array}
   */
  #takeLine(tail) {
    if (this.#pending.length === 0) return tail;
    let total = tail.byteLength;
    for (const part of this.#pending) total += part.byteLength;
    const line = new Uint8Array(total);
    let offset = 0;
    for (const part of this.#pending) {
      line.set(part, offset);
      offset += part.byteLength;
    }
    line.set(tail, offset);
    this.#pending = [];
    return line;
  }
}

/**
 * NDJSON 编解码流（对齐 SDK ndJsonStream）。
 * @param {ReadableStream<unknown>} input
 * @param {WritableStream<unknown>} output
 */
export function ndJsonStream(output, input) {
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();
  let cancelled = false;
  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let inputReader;
  let outputWrite = Promise.resolve();

  /**
   * @param {unknown} message
   * @returns {Promise<void>}
   */
  const writeJson = (message) => {
    const write = outputWrite.then(async () => {
      const writer = output.getWriter();
      try {
        await writer.write(textEncoder.encode(`${JSON.stringify(message)}\n`));
      } finally {
        writer.releaseLock();
      }
    });
    outputWrite = write.catch(() => undefined);
    return write;
  };

  const readable = new ReadableStream({
    async start(controller) {
      const lines = new LineBuffer();

      /**
       * @param {Uint8Array} lineBytes
       * @returns {Promise<void>}
       */
      const enqueueLine = async (lineBytes) => {
        const trimmedLine = textDecoder.decode(lineBytes).trim();
        if (!trimmedLine) return;
        /** @type {unknown} */
        let message;
        try {
          message = JSON.parse(trimmedLine);
        } catch {
          await writeJson(RequestError.parseError({ data: trimmedLine }).toErrorResponse());
          return;
        }
        if (isRecord(message) || Array.isArray(message)) {
          controller.enqueue(message);
        } else {
          await writeJson(RequestError.invalidRequest({ data: message }).toErrorResponse());
        }
      };

      const reader = input.getReader();
      inputReader = /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (reader);
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (cancelled) return;
          if (done) break;
          if (!value) continue;
          for (const line of lines.push(value)) {
            await enqueueLine(line);
            if (cancelled) return;
          }
        }
        if (cancelled) return;
        const lastLine = lines.flush();
        if (lastLine) await enqueueLine(lastLine);
      } catch (err) {
        if (!cancelled) controller.error(err);
        return;
      } finally {
        if (inputReader === reader) inputReader = undefined;
        reader.releaseLock();
      }
      if (!cancelled) controller.close();
    },
    cancel(reason) {
      cancelled = true;
      return /** @type {Promise<void>} */ (inputReader?.cancel(reason) ?? Promise.resolve());
    },
  });

  const writable = new WritableStream({
    write(message) {
      return writeJson(message);
    },
  });

  return { readable, writable };
}

/**
 * 双端连接：负责 JSON-RPC 消息编解码、请求/通知分发、响应匹配与取消。
 */
class Connection {
  /** @type {{readable: ReadableStream<unknown>, writable: WritableStream<unknown>}} */
  #stream;
  /** @type {Map<string, (msg: {params: unknown, id: number, signal: AbortSignal}) => unknown>} */
  #requestHandlers = new Map();
  /** @type {Map<string, (msg: {params: unknown, signal: AbortSignal}) => unknown>} */
  #notificationHandlers = new Map();
  /** @type {Map<number, {resolve: (value: unknown) => void, reject: (err: unknown) => void, cleanup?: () => void, cancellationSent?: boolean}>} */
  #pendingResponses = new Map();
  /** @type {Map<number, AbortController>} */
  #incomingRequests = new Map();
  #nextRequestId = 0;
  #abort = new AbortController();
  /** @type {Promise<void>} */
  #closedPromise;
  /** @type {ReadableStreamDefaultReader<unknown> | undefined} */
  #reader;
  #writeChain = Promise.resolve();

  /**
   * @param {{readable: ReadableStream<unknown>, writable: WritableStream<unknown>}} stream
   */
  constructor(stream) {
    this.#stream = stream;
    this.#closedPromise = new Promise((resolve) => {
      this.#abort.signal.addEventListener('abort', () => resolve());
    });
    void this.#receiveLoop();
  }

  /** @returns {Promise<void>} */
  get closed() {
    return this.#closedPromise;
  }

  /** @returns {AbortSignal} */
  get signal() {
    return this.#abort.signal;
  }

  /** @returns {unknown} */
  get closedReason() {
    return this.#abort.signal.reason ?? new Error('ACP connection closed');
  }

  /** @returns {boolean} */
  get isClosed() {
    return this.#abort.signal.aborted;
  }

  /**
   * @param {string} method
   * @param {(msg: {params: unknown, id: number, signal: AbortSignal}) => unknown} handler
   */
  setRequestHandler(method, handler) {
    this.#requestHandlers.set(method, handler);
  }

  /**
   * @param {string} method
   * @param {(msg: {params: unknown, signal: AbortSignal}) => unknown} handler
   */
  setNotificationHandler(method, handler) {
    this.#notificationHandlers.set(method, handler);
  }

  /**
   * @param {string} method
   * @param {unknown} params
   * @param {{cancellationSignal?: AbortSignal}} [options]
   * @returns {Promise<unknown>}
   */
  sendRequest(method, params, options) {
    if (this.#abort.signal.aborted) return Promise.reject(this.closedReason);
    const id = this.#nextRequestId++;
    const response = new Promise((resolve, reject) => {
      /** @type {{resolve: (value: unknown) => void, reject: (err: unknown) => void, cleanup?: () => void, cancellationSent?: boolean}} */
      const pending = { resolve, reject };
      if (options?.cancellationSignal) {
        const cancel = () => {
          if (pending.cancellationSent) return;
          pending.cancellationSent = true;
          pending.cleanup?.();
          void this.sendNotification('$/cancel_request', { requestId: id }).catch(() => undefined);
        };
        options.cancellationSignal.addEventListener('abort', cancel, { once: true });
        pending.cleanup = () => options.cancellationSignal?.removeEventListener('abort', cancel);
      }
      this.#pendingResponses.set(id, pending);
    });
    // SDK 不在本地 reject 取消中的请求；静默兜底避免 unhandled rejection。
    response.catch(() => undefined);
    void this.#sendWire({ jsonrpc: '2.0', id, method, params }).catch(() => undefined);
    return response;
  }

  /**
   * @param {string} method
   * @param {unknown} params
   * @returns {Promise<void>}
   */
  sendNotification(method, params) {
    if (this.#abort.signal.aborted) return Promise.reject(this.closedReason);
    return this.#sendWire({ jsonrpc: '2.0', method, params }).then(() => undefined);
  }

  /**
   * @param {unknown} [error]
   * @returns {void}
   */
  close(error) {
    if (this.#abort.signal.aborted) return;
    this.#abort.abort(error ?? new Error('ACP connection closed'));
    const reason = this.closedReason;
    for (const pending of this.#pendingResponses.values()) {
      pending.cleanup?.();
      pending.reject(reason);
    }
    this.#pendingResponses.clear();
    for (const controller of this.#incomingRequests.values()) controller.abort(reason);
    this.#incomingRequests.clear();
    void this.#reader?.cancel(reason).catch(() => undefined);
  }

  async #receiveLoop() {
    /** @type {unknown} */
    let closeError;
    try {
      const reader = this.#stream.readable.getReader();
      this.#reader = reader;
      try {
        while (!this.#abort.signal.aborted) {
          const { value: message, done } = await reader.read();
          if (this.#abort.signal.aborted) break;
          if (done) break;
          if (isRecord(message)) this.#receiveMessage(message);
        }
      } finally {
        reader.releaseLock();
      }
    } catch (error) {
      closeError = error;
    } finally {
      this.close(closeError);
    }
  }

  /**
   * @param {JsonRecord} message
   * @returns {void}
   */
  #receiveMessage(message) {
    if (typeof message.method === 'string') {
      if (
        'id' in message &&
        (typeof message.id === 'number' || typeof message.id === 'string')
      ) {
        this.#handleIncomingRequest(message);
      } else {
        this.#handleIncomingNotification(message);
      }
      return;
    }
    if ('id' in message && (typeof message.id === 'number' || typeof message.id === 'string')) {
      this.#handleResponse(message);
    }
  }

  /**
   * @param {JsonRecord} message
   * @returns {void}
   */
  #handleIncomingRequest(message) {
    const id = /** @type {number|string} */ (message.id);
    const controller = new AbortController();
    this.#incomingRequests.set(id, controller);
    let responded = false;
    /**
     * @param {unknown} payload
     * @returns {Promise<void>}
     */
    const respond = (payload) => {
      if (responded) return Promise.resolve();
      responded = true;
      if (this.#incomingRequests.get(id) === controller) this.#incomingRequests.delete(id);
      return this.#sendWire({ jsonrpc: '2.0', id, ...payload }).catch(() => undefined);
    };
    const handler = this.#requestHandlers.get(/** @type {string} */ (message.method));
    if (!handler) {
      void respond(RequestError.methodNotFound(/** @type {string} */ (message.method)).toResult());
      return;
    }
    Promise.resolve()
      .then(() =>
        handler({
          params: message.params,
          id: /** @type {number} */ (id),
          signal: controller.signal,
        }),
      )
      .then((result) => respond({ result: result ?? null }))
      .catch((error) => respond(errorToResult(error)));
  }

  /**
   * @param {JsonRecord} message
   * @returns {void}
   */
  #handleIncomingNotification(message) {
    if (message.method === '$/cancel_request') {
      const params = message.params;
      const requestId = isRecord(params) ? params.requestId : undefined;
      if (typeof requestId === 'number' || typeof requestId === 'string') {
        const controller = this.#incomingRequests.get(requestId);
        if (controller) {
          this.#incomingRequests.delete(requestId);
          controller.abort(RequestError.requestCancelled({ requestId }).toErrorResponse());
        }
      }
      return;
    }
    const handler = this.#notificationHandlers.get(/** @type {string} */ (message.method));
    if (!handler) return;
    Promise.resolve()
      .then(() => handler({ params: message.params, signal: this.#abort.signal }))
      .catch((error) => {
        console.error('Error handling notification', message, error);
      });
  }

  /**
   * @param {JsonRecord} message
   * @returns {void}
   */
  #handleResponse(message) {
    const pending = this.#pendingResponses.get(/** @type {number} */ (message.id));
    if (!pending) {
      console.error('Got response to unknown request', message.id);
      return;
    }
    this.#pendingResponses.delete(/** @type {number} */ (message.id));
    pending.cleanup?.();
    const error = message.error;
    if ('error' in message && isRecord(error)) {
      pending.reject(
        new RequestError(
          typeof error.code === 'number' ? error.code : 0,
          typeof error.message === 'string' ? error.message : 'Unknown error',
          error.data,
        ),
      );
    } else {
      pending.resolve(message.result);
    }
  }

  /**
   * @param {JsonRecord} message
   * @returns {Promise<void>}
   */
  #sendWire(message) {
    const write = this.#writeChain.then(() => {
      const writer = this.#stream.writable.getWriter();
      return writer.write(message).finally(() => writer.releaseLock());
    });
    this.#writeChain = write.catch(() => undefined);
    return write;
  }
}

/**
 * 出站上下文：封装某方向（agent 或 client）方法表的 request/notify。
 */
class Context {
  #connection;
  /** @type {Set<string>} */
  #emptyResultMethods;

  /**
   * @param {Connection} connection
   * @param {Set<string>} emptyResultMethods
   */
  constructor(connection, emptyResultMethods) {
    this.#connection = connection;
    this.#emptyResultMethods = emptyResultMethods;
  }

  /**
   * @param {string} method
   * @param {unknown} params
   * @param {{cancellationSignal?: AbortSignal}} [options]
   * @returns {Promise<unknown>}
   */
  request(method, params, options) {
    return this.#connection.sendRequest(method, params, options).then((result) =>
      this.#emptyResultMethods.has(method) && (result === null || result === undefined) ? {} : result,
    );
  }

  /**
   * @param {string} method
   * @param {unknown} params
   * @returns {Promise<void>}
   */
  notify(method, params) {
    return this.#connection.sendNotification(method, params);
  }
}

/**
 * @param {{readable: unknown, writable: unknown}} value
 * @returns {boolean}
 */
function isStream(value) {
  return (
    isRecord(value) && value.readable instanceof ReadableStream && value.writable instanceof WritableStream
  );
}

/**
 * 挂接 handler 到连接（客户端方向：出站上下文暴露为 ctx.agent）。
 * @param {Connection} connection
 * @param {Map<string, (ctx: any) => unknown>} requests
 * @param {Map<string, (ctx: any) => unknown>} notifications
 * @param {Context} outbound
 */
function attachClientHandlers(connection, requests, notifications, outbound) {
  for (const [method, handler] of requests) {
    connection.setRequestHandler(method, (msg) =>
      handler({ params: msg.params, requestId: msg.id, signal: msg.signal, agent: outbound }),
    );
  }
  for (const [method, handler] of notifications) {
    connection.setNotificationHandler(method, (msg) =>
      handler({ params: msg.params, signal: msg.signal, agent: outbound }),
    );
  }
}

/**
 * 挂接 handler 到连接（agent 方向：出站上下文暴露为 ctx.client）。
 * @param {Connection} connection
 * @param {Map<string, (ctx: any) => unknown>} requests
 * @param {Map<string, (ctx: any) => unknown>} notifications
 * @param {Context} outbound
 */
function attachAgentHandlers(connection, requests, notifications, outbound) {
  for (const [method, handler] of requests) {
    connection.setRequestHandler(method, (msg) =>
      handler({ params: msg.params, requestId: msg.id, signal: msg.signal, client: outbound }),
    );
  }
  for (const [method, handler] of notifications) {
    connection.setNotificationHandler(method, (msg) =>
      handler({ params: msg.params, signal: msg.signal, client: outbound }),
    );
  }
}

/**
 * @returns {[{readable: ReadableStream<unknown>, writable: WritableStream<unknown>}, {readable: ReadableStream<unknown>, writable: WritableStream<unknown>}]}
 */
function memoryStreamPair() {
  const leftToRight = new TransformStream();
  const rightToLeft = new TransformStream();
  return [
    { readable: rightToLeft.readable, writable: leftToRight.writable },
    { readable: leftToRight.readable, writable: rightToLeft.writable },
  ];
}

/**
 * ACP 客户端 app（调用方）。
 * @param {{name?: string}} [options]
 */
export function createClientApp(options = {}) {
  const { name } = options;
  /** @type {Map<string, (ctx: any) => unknown>} */
  const requests = new Map();
  /** @type {Map<string, (ctx: any) => unknown>} */
  const notifications = new Map();
  /** @type {Context | undefined} */
  let outbound;

  const app = {
    get name() {
      return name;
    },
    /**
     * @param {string} method
     * @param {(ctx: {params: unknown, requestId: number, signal: AbortSignal, agent: Context}) => unknown} handler
     * @returns {typeof app}
     */
    onRequest(method, handler) {
      requests.set(method, handler);
      return app;
    },
    /**
     * @param {string} method
     * @param {(ctx: {params: unknown, signal: AbortSignal, agent: Context}) => unknown} handler
     * @returns {typeof app}
     */
    onNotification(method, handler) {
      notifications.set(method, handler);
      return app;
    },
    /**
     * @param {{readable: ReadableStream<unknown>, writable: WritableStream<unknown>} | {connect: unknown}} target
     * @returns {Promise<{agent: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal}>}
     */
    async connect(target) {
      if (isStream(target)) {
        const connection = new Connection(target);
        outbound = new Context(connection, EMPTY_RESULT_METHODS);
        attachClientHandlers(connection, requests, notifications, outbound);
        return {
          agent: outbound,
          closed: connection.closed,
          close: (error) => connection.close(error),
          signal: connection.signal,
        };
      }
      if (typeof target !== 'object' || target === null || typeof target.connect !== 'function') {
        throw new Error('Invalid ACP transport target.');
      }
      const agentApp = /** @type {{connect: (stream: any) => {client: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal}, onConnect: unknown}} */ (target);
      const [thisStream, peerStream] = memoryStreamPair();
      // 对端 agent 连接：其出站上下文（.client）即 agent→client 方向。
      const peerHandle = agentApp.connect(peerStream);
      const connection = new Connection(thisStream);
      outbound = new Context(connection, EMPTY_RESULT_METHODS);
      attachClientHandlers(connection, requests, notifications, outbound);
      // 双向联动关闭。
      void peerHandle.closed.then(() => connection.close());
      void connection.closed.then(() => peerHandle.close());
      return {
        agent: outbound,
        closed: connection.closed,
        close: (error) => connection.close(error),
        signal: connection.signal,
      };
    },
  };
  return app;
}

/**
 * ACP agent app（测试 mock / 内嵌 agent 用）。
 * @param {{name?: string}} [options]
 */
export function createAgentApp(options = {}) {
  const { name } = options;
  /** @type {Map<string, (ctx: any) => unknown>} */
  const requests = new Map();
  /** @type {Map<string, (ctx: any) => unknown>} */
  const notifications = new Map();
  /** @type {Array<(handle: {client: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal}) => void>} */
  const connectHandlers = [];

  const agentApp = {
    get name() {
      return name;
    },
    /**
     * @param {(handle: {client: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal}) => void} handler
     * @returns {typeof agentApp}
     */
    onConnect(handler) {
      connectHandlers.push(handler);
      return agentApp;
    },
    /**
     * @overload
     * @param {string} method
     * @param {(ctx: {params: unknown, requestId: number, signal: AbortSignal, client: Context}) => unknown} handler
     * @returns {typeof agentApp}
     */
    /**
     * @overload
     * @param {string} method
     * @param {(params: unknown) => unknown} parse
     * @param {(ctx: {params: unknown, requestId: number, signal: AbortSignal, client: Context}) => unknown} handler
     * @returns {typeof agentApp}
     */
    onRequest(method, parseOrHandler, maybeHandler) {
      if (maybeHandler) {
        const parse = parseOrHandler;
        requests.set(method, (msg) => maybeHandler({ ...msg, params: parse(msg.params) }));
      } else {
        requests.set(method, parseOrHandler);
      }
      return agentApp;
    },
    /**
     * @overload
     * @param {string} method
     * @param {(ctx: {params: unknown, signal: AbortSignal, client: Context}) => unknown} handler
     * @returns {typeof agentApp}
     */
    /**
     * @overload
     * @param {string} method
     * @param {(params: unknown) => unknown} parse
     * @param {(ctx: {params: unknown, signal: AbortSignal, client: Context}) => unknown} handler
     * @returns {typeof agentApp}
     */
    onNotification(method, parseOrHandler, maybeHandler) {
      if (maybeHandler) {
        const parse = parseOrHandler;
        notifications.set(method, (msg) => maybeHandler({ ...msg, params: parse(msg.params) }));
      } else {
        notifications.set(method, parseOrHandler);
      }
      return agentApp;
    },
    /**
     * @param {{readable: ReadableStream<unknown>, writable: WritableStream<unknown>}} stream
     * @returns {{client: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal}}
     */
    connect(stream) {
      const connection = new Connection(stream);
      const outbound = new Context(connection, EMPTY_RESULT_METHODS);
      attachAgentHandlers(connection, requests, notifications, outbound);
      const handle = {
        client: outbound,
        closed: connection.closed,
        close: (error) => connection.close(error),
        signal: connection.signal,
      };
      try {
        for (const handler of connectHandlers) handler(handle);
      } catch (error) {
        connection.close(error);
        throw error;
      }
      return handle;
    },
  };
  return agentApp;
}
