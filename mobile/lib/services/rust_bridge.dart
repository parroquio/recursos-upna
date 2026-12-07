import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'dart:isolate';

import 'package:ffi/ffi.dart';
import 'package:path_provider/path_provider.dart';

typedef _RustInvokeNative = Pointer<Utf8> Function(Pointer<Utf8>, Pointer<Utf8>);
typedef _RustInvokeDart = Pointer<Utf8> Function(Pointer<Utf8>, Pointer<Utf8>);
typedef _RustFreeNative = Void Function(Pointer<Utf8>);
typedef _RustFreeDart = void Function(Pointer<Utf8>);

DynamicLibrary _openLib() {
  if (Platform.isAndroid || Platform.isLinux) {
    return DynamicLibrary.open('librecursos_upna_mobile.so');
  }
  if (Platform.isWindows) {
    return DynamicLibrary.open('recursos_upna_mobile.dll');
  }
  if (Platform.isMacOS || Platform.isIOS) {
    return DynamicLibrary.process();
  }
  throw UnsupportedError('Unsupported platform: ${Platform.operatingSystem}');
}

String _invokeRawSync(String cmd, String argsJson) {
  final lib = _openLib();
  final invokeFn = lib.lookupFunction<_RustInvokeNative, _RustInvokeDart>('rust_invoke');
  final freeFn = lib.lookupFunction<_RustFreeNative, _RustFreeDart>('rust_free_string');

  final cmdPtr = cmd.toNativeUtf8();
  final argsPtr = argsJson.toNativeUtf8();
  Pointer<Utf8>? outPtr;
  try {
    outPtr = invokeFn(cmdPtr, argsPtr);
    return outPtr.toDartString();
  } finally {
    calloc.free(cmdPtr);
    calloc.free(argsPtr);
    if (outPtr != null && outPtr != nullptr) {
      freeFn(outPtr);
    }
  }
}

class RustBridge {
  static bool _initialized = false;

  static Future<void> ensureInitialized() async {
    if (_initialized) return;
    final dataDir = await getApplicationDocumentsDirectory();
    final cacheDir = await getTemporaryDirectory();
    await invoke('init', {
      'app_data_dir': dataDir.path,
      'cache_dir': cacheDir.path,
    });
    _initialized = true;
  }

  static Future<dynamic> invoke(String cmd, [Map<String, dynamic>? args]) async {
    final payload = jsonEncode(args ?? const <String, dynamic>{});
    final raw = await Isolate.run(() => _invokeRawSync(cmd, payload));
    final decoded = jsonDecode(raw) as Map<String, dynamic>;
    if (decoded.containsKey('err')) {
      throw Exception(decoded['err'].toString());
    }
    return decoded['ok'];
  }
}
