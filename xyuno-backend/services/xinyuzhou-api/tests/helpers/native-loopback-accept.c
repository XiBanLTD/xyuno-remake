#define _POSIX_C_SOURCE 200809L
#include <node_api.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>

typedef struct {
    int listener;
    int stop[2];
    pthread_t thread;
    napi_threadsafe_function dispatch;
    bool active;
    bool cleanup_hook;
} Acceptor;

static void deliver(napi_env env, napi_value callback, void *context, void *data) {
    (void)context;
    int fd = (int)(intptr_t)data;
    napi_value receiver, argument, accepted;
    bool owned = false;
    if (env && callback &&
        napi_get_undefined(env, &receiver) == napi_ok &&
        napi_create_int32(env, fd, &argument) == napi_ok &&
        napi_call_function(env, receiver, callback, 1, &argument, &accepted) == napi_ok) {
        napi_get_value_bool(env, accepted, &owned);
    }
    if (!owned) close(fd);
}

static void *accept_loop(void *data) {
    Acceptor *state = data;
    struct pollfd fds[] = {{state->stop[0], POLLIN, 0}, {state->listener, POLLIN, 0}};
    for (;;) {
        if (poll(fds, 2, -1) < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (fds[0].revents || !(fds[1].revents & POLLIN)) break;
        int fd = accept(state->listener, NULL, NULL);
        if (fd < 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR || errno == ECONNABORTED) continue;
            break;
        }
        if (fcntl(fd, F_SETFD, FD_CLOEXEC) < 0 || fcntl(fd, F_SETFL, O_NONBLOCK) < 0 ||
            napi_call_threadsafe_function(state->dispatch, (void *)(intptr_t)fd, napi_tsfn_nonblocking) != napi_ok)
            close(fd);
    }
    close(state->listener);
    return NULL;
}

static void stop(Acceptor *state) {
    if (!state->active) return;
    state->active = false;
    // Closing the signal pipe wakes poll even if no network traffic arrives.
    close(state->stop[1]);
    pthread_join(state->thread, NULL);
    close(state->stop[0]);
    napi_release_threadsafe_function(state->dispatch, napi_tsfn_abort);
}

static void cleanup(void *data) {
    Acceptor *state = data;
    state->cleanup_hook = false;
    stop(state);
}

static void finalize(napi_env env, void *data, void *hint) {
    (void)hint;
    Acceptor *state = data;
    if (state->cleanup_hook) napi_remove_env_cleanup_hook(env, cleanup, state);
    stop(state);
    free(state);
}

static napi_value close_listener(napi_env env, napi_callback_info info) {
    napi_value argument;
    size_t argc = 1;
    Acceptor *state;
    if (napi_get_cb_info(env, info, &argc, &argument, NULL, NULL) != napi_ok || argc != 1 ||
        napi_get_value_external(env, argument, (void **)&state) != napi_ok) {
        napi_throw_type_error(env, NULL, "expected native accept handle");
        return NULL;
    }
    stop(state);
    return NULL;
}

static napi_value listen_loopback(napi_env env, napi_callback_info info) {
    napi_value argument, name, result, port, handle;
    size_t argc = 1;
    napi_valuetype type;
    if (napi_get_cb_info(env, info, &argc, &argument, NULL, NULL) != napi_ok || argc != 1 ||
        napi_typeof(env, argument, &type) != napi_ok || type != napi_function) {
        napi_throw_type_error(env, NULL, "expected native accept callback");
        return NULL;
    }
    Acceptor *state = calloc(1, sizeof(*state));
    if (!state) {
        napi_throw_error(env, NULL, "cannot allocate native accept state");
        return NULL;
    }
    state->stop[0] = state->stop[1] = -1;
    struct sockaddr_in address = {0};
    address.sin_family = AF_INET;
    socklen_t size = sizeof(address);
    state->listener = socket(AF_INET, SOCK_STREAM, 0);
    if (state->listener < 0 || fcntl(state->listener, F_SETFD, FD_CLOEXEC) < 0 ||
        fcntl(state->listener, F_SETFL, O_NONBLOCK) < 0 ||
        inet_pton(AF_INET, "127.0.0.1", &address.sin_addr) != 1 ||
        bind(state->listener, (struct sockaddr *)&address, size) < 0 ||
        getsockname(state->listener, (struct sockaddr *)&address, &size) < 0 ||
        listen(state->listener, SOMAXCONN) < 0 || pipe(state->stop) < 0 ||
        fcntl(state->stop[0], F_SETFD, FD_CLOEXEC) < 0 || fcntl(state->stop[1], F_SETFD, FD_CLOEXEC) < 0 ||
        napi_create_string_utf8(env, "local accept", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_threadsafe_function(env, argument, NULL, name, 2048, 1, NULL, NULL, NULL, deliver, &state->dispatch) != napi_ok)
        goto fail;
    if (napi_unref_threadsafe_function(env, state->dispatch) != napi_ok ||
        pthread_create(&state->thread, NULL, accept_loop, state) != 0)
        goto fail;
    state->active = true;
    if (napi_add_env_cleanup_hook(env, cleanup, state) != napi_ok) goto fail;
    state->cleanup_hook = true;
    if (napi_create_object(env, &result) != napi_ok ||
        napi_create_uint32(env, ntohs(address.sin_port), &port) != napi_ok ||
        napi_set_named_property(env, result, "port", port) != napi_ok ||
        napi_create_external(env, state, finalize, NULL, &handle) != napi_ok)
        goto fail;
    if (napi_set_named_property(env, result, "handle", handle) != napi_ok) {
        stop(state);
        napi_throw_error(env, NULL, "cannot return native accept handle");
        return NULL;
    }
    return result;

fail:
    if (state->cleanup_hook) napi_remove_env_cleanup_hook(env, cleanup, state);
    if (state->active) stop(state);
    else {
        if (state->dispatch) napi_release_threadsafe_function(state->dispatch, napi_tsfn_abort);
        if (state->listener >= 0) close(state->listener);
        if (state->stop[0] >= 0) close(state->stop[0]);
        if (state->stop[1] >= 0) close(state->stop[1]);
    }
    free(state);
    napi_throw_error(env, NULL, "cannot initialize native loopback accept");
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        {.utf8name = "listen", .method = listen_loopback},
        {.utf8name = "close", .method = close_listener},
    };
    if (napi_define_properties(env, exports, 2, methods) != napi_ok) return NULL;
    return exports;
}
