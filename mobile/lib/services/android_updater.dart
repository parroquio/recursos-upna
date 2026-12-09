import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

const String kAndroidAppVersion = String.fromEnvironment(
  'APP_VERSION',
  defaultValue: '4.1.2',
);
const String _kGithubOwner = 'parroquio';
const String _kGithubRepo = 'recursos-upna';

class AndroidUpdater extends ChangeNotifier {
  static const MethodChannel _systemChannel = MethodChannel('com.recursosupna.app/system');

  String state = 'idle'; // idle | checking | downloading | ready | up_to_date | error
  String? availableVersion;
  String? releaseNotes;
  String? downloadedApkPath;
  String? error;
  bool bannerDismissed = false;
  DateTime? _lastCheckedAt;

  static String? extractChangelogNotes(String? body) {
    if (body == null) return null;
    final trimmed = body.trim();
    if (trimmed.isEmpty) return null;
    final match = RegExp(
      r'<summary>\s*changelog\s*</summary>([\s\S]*?)</details>',
      caseSensitive: false,
    ).firstMatch(trimmed);
    if (match != null) {
      final inner = match.group(1)?.trim();
      if (inner != null && inner.isNotEmpty) return inner;
    }
    return trimmed;
  }

  static String normalizeVersion(String raw) {
    return raw.trim().replaceFirst(RegExp(r'^(android-|desktop-)?[vV]?'), '');
  }

  static List<int>? parseSemver(String raw) {
    final core = normalizeVersion(raw).split(RegExp(r'[-+]')).first;
    final parts = core.split('.');
    if (parts.isEmpty) return null;
    final major = int.tryParse(parts[0]);
    final minor = parts.length > 1 ? int.tryParse(parts[1]) : 0;
    final patch = parts.length > 2 ? int.tryParse(parts[2]) : 0;
    if (major == null || minor == null || patch == null) return null;
    return [major, minor, patch];
  }

  static bool isNewer(String candidate, String current) {
    final c = parseSemver(candidate);
    final cur = parseSemver(current);
    if (c == null || cur == null) return false;
    for (int i = 0; i < 3; i++) {
      if (c[i] != cur[i]) return c[i] > cur[i];
    }
    return false;
  }

  void dismissBanner() {
    bannerDismissed = true;
    notifyListeners();
  }

  Future<void> checkAndDownload({bool force = false}) async {
    if (state == 'checking' || state == 'downloading') return;
    if (!force &&
        _lastCheckedAt != null &&
        DateTime.now().difference(_lastCheckedAt!) < const Duration(seconds: 30)) {
      return;
    }
    _lastCheckedAt = DateTime.now();
    state = 'checking';
    error = null;
    notifyListeners();

    try {
      final uri = Uri.parse(
        'https://api.github.com/repos/$_kGithubOwner/$_kGithubRepo/releases?per_page=20',
      );
      final resp = await http.get(uri, headers: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'recursos-upna-android/$kAndroidAppVersion',
      }).timeout(const Duration(seconds: 20));

      if (resp.statusCode != 200) {
        state = 'error';
        error = 'HTTP ${resp.statusCode}';
        notifyListeners();
        return;
      }

      final releases = (jsonDecode(resp.body) as List).cast<Map<String, dynamic>>();
      Map<String, dynamic>? release;
      Map<String, dynamic>? apkAsset;
      String? bestVersion;

      for (final r in releases) {
        if (r['draft'] == true || r['prerelease'] == true) continue;
        final tag = (r['tag_name'] ?? '').toString();
        if (tag.toLowerCase().startsWith('desktop-')) continue;
        final assets = (r['assets'] as List?) ?? const [];
        Map<String, dynamic>? foundApk;
        for (final a in assets) {
          final m = a as Map<String, dynamic>;
          final name = (m['name'] ?? '').toString().toLowerCase();
          if (name.endsWith('.apk')) {
            foundApk = m;
            break;
          }
        }
        if (foundApk == null) continue;
        final ver = normalizeVersion(tag);
        if (bestVersion == null || isNewer(ver, bestVersion)) {
          bestVersion = ver;
          release = r;
          apkAsset = foundApk;
        }
      }

      if (release == null || apkAsset == null || bestVersion == null) {
        state = 'up_to_date';
        notifyListeners();
        return;
      }

      final latest = bestVersion;
      if (!isNewer(latest, kAndroidAppVersion)) {
        state = 'up_to_date';
        notifyListeners();
        return;
      }

      availableVersion = latest;
      releaseNotes = extractChangelogNotes(release['body'] as String?);

      final tmpDir = await getTemporaryDirectory();
      final updatesDir = Directory('${tmpDir.path}/apk_updates');
      await updatesDir.create(recursive: true);
      final apkFile = File('${updatesDir.path}/Recursos-UPNA_${latest}_android.apk');

      if (await apkFile.exists() && await apkFile.length() > 1024 * 1024) {
        downloadedApkPath = apkFile.path;
        state = 'ready';
        bannerDismissed = false;
        notifyListeners();
        return;
      }

      state = 'downloading';
      notifyListeners();

      final dlUrl = Uri.parse(apkAsset['browser_download_url'].toString());
      final partFile = File('${apkFile.path}.part');
      final client = http.Client();
      try {
        final req = http.Request('GET', dlUrl)
          ..headers['User-Agent'] = 'recursos-upna-android/$kAndroidAppVersion';
        final streamed = await client.send(req).timeout(const Duration(minutes: 5));
        if (streamed.statusCode != 200) {
          state = 'error';
          error = 'Download failed (HTTP ${streamed.statusCode})';
          notifyListeners();
          return;
        }
        final sink = partFile.openWrite();
        int totalBytes = 0;
        await for (final chunk in streamed.stream) {
          sink.add(chunk);
          totalBytes += chunk.length;
        }
        await sink.flush();
        await sink.close();
        if (totalBytes < 1024 * 1024) {
          if (await partFile.exists()) await partFile.delete();
          state = 'error';
          error = 'APK descargado incompleto ($totalBytes bytes)';
          notifyListeners();
          return;
        }
      } finally {
        client.close();
      }
      if (await apkFile.exists()) await apkFile.delete();
      await partFile.rename(apkFile.path);

      // Clean up older APKs
      for (final ent in updatesDir.listSync()) {
        if (ent is File && ent.path != apkFile.path) {
          try {
            await ent.delete();
          } catch (_) {}
        }
      }

      downloadedApkPath = apkFile.path;
      state = 'ready';
      bannerDismissed = false;
      notifyListeners();
    } catch (e) {
      state = 'error';
      error = e.toString();
      notifyListeners();
    }
  }

  Future<void> installDownloadedApk() async {
    final path = downloadedApkPath;
    if (path == null || !await File(path).exists()) {
      throw Exception('No hay ningún APK descargado listo para instalar.');
    }
    try {
      final canInstall = await _systemChannel.invokeMethod<bool>('canRequestPackageInstalls');
      if (canInstall == false) {
        await _systemChannel.invokeMethod<bool>('openUnknownSourcesSettings');
        throw Exception('Activa "Permitir desde esta fuente" en Ajustes y vuelve a pulsar Instalar.');
      }
    } on PlatformException {
      // Fall through to OpenFilex if channel unavailable
    }
    final res = await OpenFilex.open(path, type: 'application/vnd.android.package-archive');
    if (res.type != ResultType.done) {
      throw Exception(
        res.message.isNotEmpty
            ? 'No se pudo abrir el instalador: ${res.message}'
            : 'No se pudo abrir el instalador del APK.',
      );
    }
  }
}
