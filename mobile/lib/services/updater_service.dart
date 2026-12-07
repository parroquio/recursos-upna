import 'dart:convert';
import 'dart:io';

import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

class AndroidUpdateInfo {
  final String currentVersion;
  final String? availableVersion;
  final String? apkUrl;
  final String? downloadedApkPath;
  final String state; // idle, checking, downloading, ready, up_to_date, error
  final String? error;

  const AndroidUpdateInfo({
    required this.currentVersion,
    this.availableVersion,
    this.apkUrl,
    this.downloadedApkPath,
    this.state = 'idle',
    this.error,
  });

  AndroidUpdateInfo copyWith({
    String? availableVersion,
    String? apkUrl,
    String? downloadedApkPath,
    String? state,
    String? error,
  }) =>
      AndroidUpdateInfo(
        currentVersion: currentVersion,
        availableVersion: availableVersion ?? this.availableVersion,
        apkUrl: apkUrl ?? this.apkUrl,
        downloadedApkPath: downloadedApkPath ?? this.downloadedApkPath,
        state: state ?? this.state,
        error: error,
      );
}

class AndroidUpdaterService {
  static const String currentVersion = '2.2.0';
  static const String _latestApi = 'https://api.github.com/repos/parroquio/recursos-upna/releases/latest';

  static List<int>? _parseSemver(String raw) {
    final clean = raw.trim().replaceFirst(RegExp(r'^[vV]'), '').split(RegExp(r'[-+]')).first;
    final parts = clean.split('.');
    if (parts.isEmpty) return null;
    final major = int.tryParse(parts[0]);
    final minor = parts.length > 1 ? int.tryParse(parts[1]) : 0;
    final patch = parts.length > 2 ? int.tryParse(parts[2]) : 0;
    if (major == null || minor == null || patch == null) return null;
    return [major, minor, patch];
  }

  static bool isNewer(String candidate, String current) {
    final c = _parseSemver(candidate);
    final cur = _parseSemver(current);
    if (c == null || cur == null) return false;
    for (int i = 0; i < 3; i++) {
      if (c[i] > cur[i]) return true;
      if (c[i] < cur[i]) return false;
    }
    return false;
  }

  static Future<AndroidUpdateInfo> checkAndDownload({
    void Function(AndroidUpdateInfo)? onProgress,
  }) async {
    var info = const AndroidUpdateInfo(currentVersion: currentVersion, state: 'checking');
    onProgress?.call(info);

    final client = HttpClient()..connectionTimeout = const Duration(seconds: 15);
    try {
      final req = await client.getUrl(Uri.parse(_latestApi));
      req.headers.set('Accept', 'application/vnd.github+json');
      req.headers.set('User-Agent', 'recursos-upna-android/$currentVersion');
      final resp = await req.close();
      if (resp.statusCode != 200) {
        info = info.copyWith(state: 'error', error: 'HTTP ${resp.statusCode}');
        onProgress?.call(info);
        return info;
      }

      final body = await utf8.decodeStream(resp);
      final json = jsonDecode(body) as Map<String, dynamic>;
      if (json['draft'] == true || json['prerelease'] == true) {
        info = info.copyWith(state: 'up_to_date');
        onProgress?.call(info);
        return info;
      }

      final tag = (json['tag_name'] ?? '').toString();
      final latest = tag.replaceFirst(RegExp(r'^[vV]'), '');
      if (!isNewer(latest, currentVersion)) {
        info = info.copyWith(state: 'up_to_date');
        onProgress?.call(info);
        return info;
      }

      final assets = (json['assets'] as List? ?? []).cast<Map<String, dynamic>>();
      final apkAsset = assets.where((a) => (a['name'] ?? '').toString().toLowerCase().endsWith('.apk')).firstOrNull;
      if (apkAsset == null) {
        info = info.copyWith(state: 'up_to_date');
        onProgress?.call(info);
        return info;
      }

      final apkUrl = apkAsset['browser_download_url'] as String;
      final tempDir = await getTemporaryDirectory();
      final apkFile = File('${tempDir.path}/recursos-upna-$latest.apk');
      if (await apkFile.exists() && await apkFile.length() > 1000000) {
        info = info.copyWith(
          state: 'ready',
          availableVersion: latest,
          apkUrl: apkUrl,
          downloadedApkPath: apkFile.path,
        );
        onProgress?.call(info);
        return info;
      }

      info = info.copyWith(state: 'downloading', availableVersion: latest, apkUrl: apkUrl);
      onProgress?.call(info);

      final dlReq = await client.getUrl(Uri.parse(apkUrl));
      dlReq.headers.set('User-Agent', 'recursos-upna-android/$currentVersion');
      final dlResp = await dlReq.close();
      if (dlResp.statusCode != 200) {
        info = info.copyWith(state: 'error', error: 'HTTP ${dlResp.statusCode}');
        onProgress?.call(info);
        return info;
      }

      final partFile = File('${apkFile.path}.part');
      final sink = partFile.openWrite();
      await dlResp.pipe(sink);
      await sink.close();
      if (await apkFile.exists()) await apkFile.delete();
      await partFile.rename(apkFile.path);

      info = info.copyWith(
        state: 'ready',
        availableVersion: latest,
        apkUrl: apkUrl,
        downloadedApkPath: apkFile.path,
      );
      onProgress?.call(info);
      return info;
    } catch (e) {
      info = info.copyWith(state: 'error', error: e.toString());
      onProgress?.call(info);
      return info;
    } finally {
      client.close();
    }
  }

  static Future<void> installApk(String path) async {
    await OpenFilex.open(path, type: 'application/vnd.android.package-archive');
  }
}
