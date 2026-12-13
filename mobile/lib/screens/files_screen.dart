import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

import '../models/models.dart';
import '../services/haptics.dart';
import '../services/notifications_service.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';
import 'announcements_screen.dart';
import 'assignments_screen.dart';
import 'internal_mail_screen.dart';
import 'settings_screen.dart';

String formatFileSize(int bytes) {
  if (bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  double val = bytes.toDouble();
  int i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return '${val.toStringAsFixed(i == 0 ? 0 : 1)} ${units[i]}';
}

Future<String> getMobileDownloadRoot() async {
  if (Platform.isAndroid) {
    final publicDownloads = Directory('/storage/emulated/0/Download/RecursosUPNA');
    try {
      await publicDownloads.create(recursive: true);
      return publicDownloads.path;
    } catch (_) {}
    final ext = await getExternalStorageDirectory();
    if (ext != null) {
      final dir = Directory('${ext.path}/Downloads');
      await dir.create(recursive: true);
      return dir.path;
    }
  }
  final docs = await getApplicationDocumentsDirectory();
  final dir = Directory('${docs.path}/Downloads');
  await dir.create(recursive: true);
  return dir.path;
}

class FilesScreen extends StatefulWidget {
  final AppState appState;
  const FilesScreen({super.key, required this.appState});

  @override
  State<FilesScreen> createState() => _FilesScreenState();
}

class _FilesScreenState extends State<FilesScreen> {
  String _filter = '';

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final subjects = widget.appState.enrolledSubjects.where((s) {
      if (_filter.isEmpty) return true;
      final q = _filter.toLowerCase();
      return s.name.toLowerCase().contains(q) ||
          s.code.toLowerCase().contains(q) ||
          s.degree.toLowerCase().contains(q);
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: Text(i18n.t('files.mySubjects')),
        actions: [
          if (widget.appState.allSubjects.isNotEmpty)
            IconButton(
              icon: const Icon(Icons.edit_outlined),
              tooltip: i18n.t('files.editSubjects'),
              onPressed: () {
                Haptics.selection();
                Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) => _EditSubjectsScreen(appState: widget.appState),
                  ),
                );
              },
            ),
          IconButton(
            icon: const Icon(Icons.refresh),
            tooltip: i18n.t('files.goToCatalog'),
            onPressed: () {
              Haptics.light();
              widget.appState.syncSubjects(force: true);
            },
          ),
          IconButton(
            icon: const Icon(Icons.settings_outlined),
            tooltip: i18n.t('nav.settings'),
            onPressed: () {
              Haptics.selection();
              Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => SettingsScreen(appState: widget.appState),
                ),
              );
            },
          ),
        ],
      ),
      body: Column(
        children: [
          if (widget.appState.enrolledSubjects.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
              child: TextField(
                onChanged: (v) => setState(() => _filter = v.trim()),
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: i18n.t('files.filterSubjects'),
                  isDense: true,
                  border: const OutlineInputBorder(),
                ),
              ),
            ),
          Expanded(
            child: subjects.isEmpty
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(28),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.folder_open_outlined, size: 52, color: Theme.of(context).colorScheme.outline),
                          const SizedBox(height: 12),
                          Text(i18n.t('files.noEnrolled'), textAlign: TextAlign.center),
                          const SizedBox(height: 16),
                          FilledButton.icon(
                            icon: const Icon(Icons.refresh, size: 18),
                            onPressed: () {
                              Haptics.light();
                              widget.appState.syncSubjects(force: true);
                            },
                            label: Text(i18n.t('files.goToCatalog')),
                          ),
                        ],
                      ),
                    ),
                  )
                : RefreshIndicator(
                    onRefresh: () => widget.appState.syncSubjects(force: true),
                    child: ListView.separated(
                    itemCount: subjects.length,
                    separatorBuilder: (_, __) => const Divider(height: 1),
                    itemBuilder: (ctx, i) {
                      final s = subjects[i];
                      final langLabel = i18n.translateCatalogLang(s.languageCode, s.languageName);
                      return ListTile(
                        leading: const CircleAvatar(child: Icon(Icons.folder)),
                        title: Text(s.name, maxLines: 2, overflow: TextOverflow.ellipsis),
                        subtitle: Text(
                          '${s.code} · $langLabel',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: () {
                          Haptics.light();
                          Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => SubjectFilesScreen(appState: widget.appState, subject: s),
                            ),
                          );
                        },
                      );
                    },
                  ),
                  ),
          ),
        ],
      ),
    );
  }
}

class SubjectFilesScreen extends StatefulWidget {
  final AppState appState;
  final Subject subject;
  const SubjectFilesScreen({super.key, required this.appState, required this.subject});

  @override
  State<SubjectFilesScreen> createState() => _SubjectFilesScreenState();
}

class _SubjectFilesScreenState extends State<SubjectFilesScreen> {
  String _relPath = '';
  String _search = '';
  String _sortKey = 'name';
  bool _sortAsc = true;
  bool _loading = true;
  String? _error;
  List<WebDavItem> _items = [];
  String? _citasUrl;
  bool _hasInternalMail = false;
  int _internalMailUnread = 0;

  @override
  void initState() {
    super.initState();
    _loadDir('');
    _loadCitasUrl();
    _loadInternalMailStatus();
  }

  Future<void> _loadInternalMailStatus() async {
    Future<void> fetch(bool refresh) async {
      try {
        final res = await RustBridge.invoke('internal_mail_list_folders', {
          'subject_id': widget.subject.id,
          'refresh': refresh,
        }) as Map<String, dynamic>;
        final folders = ((res['folders'] as List?) ?? const [])
            .map((e) => InternalMailFolder.fromJson(e as Map<String, dynamic>))
            .toList();
        if (!mounted) return;
        final received = folders
            .where((f) => f.title.trim().toLowerCase() == 'pvt_received')
            .firstOrNull;
        setState(() {
          _hasInternalMail = folders.isNotEmpty;
          _internalMailUnread = received?.unreadCount ?? 0;
        });
      } catch (_) {}
    }

    await fetch(false);
    await fetch(true);
  }

  Future<void> _loadCitasUrl() async {
    try {
      final url = await RustBridge.invoke('get_subject_citas_url', {
        'subject_id': widget.subject.id,
      }) as String?;
      if (mounted && url != null && url.isNotEmpty) {
        setState(() => _citasUrl = url);
      }
    } catch (_) {}
  }

  Future<void> _openCitas() async {
    final url = _citasUrl;
    if (url == null || url.isEmpty) return;
    Haptics.selection();
    try {
      final res = await RustBridge.invoke('citas_portal_session', {'url': url}) as Map<String, dynamic>;
      final targetUrl = (res['url'] ?? url) as String;
      final cookie = (res['cookie'] ?? '') as String;
      if (!mounted) return;
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => AssignmentPortalWebViewScreen(
            title: '${widget.appState.i18n.t('files.subjectCitas')} · ${widget.subject.name}',
            url: targetUrl,
            cookieHeader: cookie,
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _loadDir(String relPath) async {
    setState(() {
      _relPath = relPath;
      _loading = true;
      _error = null;
    });
    try {
      final raw = await RustBridge.invoke('list_webdav_dir', {
        'subject_id': widget.subject.id,
        'rel_path': relPath,
      }) as List;
      if (!mounted) return;
      setState(() {
        _items = raw.map((e) => WebDavItem.fromJson(e as Map<String, dynamic>)).toList();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _items = [];
        _loading = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  List<WebDavItem> get _filteredAndSorted {
    final q = _search.toLowerCase();
    final list = _items.where((it) => q.isEmpty || it.name.toLowerCase().contains(q)).toList();
    list.sort((a, b) {
      if (a.isDir != b.isDir) return a.isDir ? -1 : 1;
      int cmp = 0;
      switch (_sortKey) {
        case 'type':
          cmp = a.extension.toLowerCase().compareTo(b.extension.toLowerCase());
          break;
        case 'size':
          cmp = a.size.compareTo(b.size);
          break;
        case 'date':
          final da = DateTime.tryParse(a.lastModified ?? '')?.millisecondsSinceEpoch ?? 0;
          final db = DateTime.tryParse(b.lastModified ?? '')?.millisecondsSinceEpoch ?? 0;
          cmp = da.compareTo(db);
          break;
        default:
          cmp = a.name.toLowerCase().compareTo(b.name.toLowerCase());
      }
      if (cmp == 0) cmp = a.name.toLowerCase().compareTo(b.name.toLowerCase());
      return _sortAsc ? cmp : -cmp;
    });
    return list;
  }

  Future<void> _openItem(WebDavItem item, {bool forceExternal = false}) async {
    final i18n = widget.appState.i18n;
    if (item.isDir) {
      await _loadDir(item.relPath);
      return;
    }
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(SnackBar(content: Text(i18n.t('files.downloading', {'name': item.name}))));
    try {
      final res = await RustBridge.invoke('preview_webdav_file', {
        'subject_id': widget.subject.id,
        'rel_path': item.relPath,
        'file_name': item.name,
      }) as Map<String, dynamic>;
      final localPath = res['local_path'] as String;
      final ext = (res['extension'] as String? ?? '').toLowerCase();
      final isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].contains(ext);
      final isText = [
        'txt', 'md', 'csv', 'json', 'xml', 'html', 'css', 'js', 'ts', 'py', 'rs',
        'c', 'cpp', 'h', 'java', 'sql', 'sh', 'yml', 'yaml', 'toml', 'log'
      ].contains(ext);

      if (!mounted) return;
      if (!forceExternal && (isImage || isText)) {
        await Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => FilePreviewScreen(
              appState: widget.appState,
              fileName: item.name,
              localPath: localPath,
              isImage: isImage,
            ),
          ),
        );
      } else {
        await OpenFilex.open(localPath);
      }
    } catch (e) {
      if (mounted) {
        messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _downloadFile(WebDavItem item) async {
    final i18n = widget.appState.i18n;
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(SnackBar(content: Text(i18n.t('files.downloading', {'name': item.name}))));
    try {
      final destDir = await getMobileDownloadRoot();
      final savedPath = await RustBridge.invoke('download_webdav_file', {
        'subject_id': widget.subject.id,
        'rel_path': item.relPath,
        'file_name': item.name,
        'dest_dir': destDir,
      }) as String;
      if ((widget.appState.settings?.notifications ?? true) &&
          (widget.appState.settings?.notifDownloads ?? true)) {
        await NotificationsService.show(
          title: i18n.t('files.downloadNotifTitle'),
          body: i18n.t('files.downloadNotifBody', {'name': item.name}),
        );
      }
      if (mounted) {
        messenger.showSnackBar(SnackBar(content: Text(i18n.t('files.savedTo', {'path': savedPath}))));
      }
    } catch (e) {
      if (mounted) {
        messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _downloadFolder(String relPath, String folderName) async {
    final i18n = widget.appState.i18n;
    final messenger = ScaffoldMessenger.of(context);
    final name = folderName.isEmpty ? widget.subject.name : folderName;
    messenger.showSnackBar(SnackBar(content: Text(i18n.t('files.downloading', {'name': name}))));
    try {
      final destDir = await getMobileDownloadRoot();
      final summary = await RustBridge.invoke('download_webdav_folder', {
        'subject_id': widget.subject.id,
        'rel_path': relPath,
        'folder_name': name,
        'dest_dir': destDir,
      }) as Map<String, dynamic>;
      final count = summary['files_downloaded'] ?? 0;
      if (mounted) {
        messenger.showSnackBar(SnackBar(content: Text(i18n.t('files.folderDownloaded', {'count': count}))));
      }
    } catch (e) {
      if (mounted) {
        messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  IconData _iconForItem(WebDavItem it) {
    if (it.isDir) return Icons.folder;
    final ext = it.extension.toLowerCase();
    if (ext == 'pdf') return Icons.picture_as_pdf;
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].contains(ext)) return Icons.image;
    if (['mp4', 'webm', 'mov', 'mkv'].contains(ext)) return Icons.movie;
    if (['mp3', 'wav', 'ogg', 'm4a'].contains(ext)) return Icons.audiotrack;
    if (['zip', 'rar', '7z', 'tar', 'gz'].contains(ext)) return Icons.archive;
    return Icons.insert_drive_file;
  }

  void _showItemSheet(WebDavItem item) {
    Haptics.medium();
    final i18n = widget.appState.i18n;
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: Text(item.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.bold)),
            ),
            const Divider(height: 1),
            if (item.isDir) ...[
              ListTile(
                leading: const Icon(Icons.folder_open),
                title: Text(i18n.t('files.open')),
                onTap: () {
                  Navigator.pop(ctx);
                  _loadDir(item.relPath);
                },
              ),
              ListTile(
                leading: const Icon(Icons.download),
                title: Text(i18n.t('files.downloadFolder')),
                onTap: () {
                  Navigator.pop(ctx);
                  _downloadFolder(item.relPath, item.name);
                },
              ),
            ] else ...[
              ListTile(
                leading: const Icon(Icons.visibility),
                title: Text(i18n.t('files.open')),
                onTap: () {
                  Navigator.pop(ctx);
                  _openItem(item);
                },
              ),
              ListTile(
                leading: const Icon(Icons.open_in_new),
                title: Text(i18n.t('files.openExternal')),
                onTap: () {
                  Navigator.pop(ctx);
                  _openItem(item, forceExternal: true);
                },
              ),
              ListTile(
                leading: const Icon(Icons.download),
                title: Text(i18n.t('files.download')),
                onTap: () {
                  Navigator.pop(ctx);
                  _downloadFile(item);
                },
              ),
            ],
            ListTile(
              leading: const Icon(Icons.copy),
              title: Text(i18n.t('files.copyName')),
              onTap: () {
                Navigator.pop(ctx);
                Clipboard.setData(ClipboardData(text: item.name));
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(i18n.t('files.nameCopied'))));
              },
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final parts = _relPath.split('/').where((p) => p.isNotEmpty).toList();
    final items = _filteredAndSorted;

    return PopScope(
      canPop: parts.isEmpty,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && parts.isNotEmpty) {
          final parent = parts.sublist(0, parts.length - 1).join('/');
          _loadDir(parent);
        }
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(widget.subject.name, maxLines: 1, overflow: TextOverflow.ellipsis),
          actions: [
            PopupMenuButton<String>(
              icon: const Icon(Icons.sort),
              onSelected: (k) {
                setState(() {
                  if (_sortKey == k) {
                    _sortAsc = !_sortAsc;
                  } else {
                    _sortKey = k;
                    _sortAsc = true;
                  }
                });
              },
              itemBuilder: (_) => [
                PopupMenuItem(value: 'name', child: Text(i18n.t('files.sortName'))),
                PopupMenuItem(value: 'type', child: Text(i18n.t('files.sortType'))),
                PopupMenuItem(value: 'size', child: Text(i18n.t('files.sortSize'))),
                PopupMenuItem(value: 'date', child: Text(i18n.t('files.sortDate'))),
              ],
            ),
            IconButton(
              icon: const Icon(Icons.download),
              tooltip: i18n.t('files.downloadFolder'),
              onPressed: () {
                final folderName = parts.isNotEmpty ? parts.last : widget.subject.name;
                _downloadFolder(_relPath, folderName);
              },
            ),
          ],
        ),
        body: Column(
          children: [
            // Subject sections bar (Announcements, Tasks, Internal Mail, Sign-up)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
              child: SizedBox(
                width: double.infinity,
                child: Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    ActionChip(
                      avatar: const Icon(Icons.campaign_outlined, size: 18),
                      label: Text(i18n.t('files.subjectAnnouncements')),
                      onPressed: () {
                        Haptics.selection();
                        Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => AnnouncementsScreen(
                              appState: widget.appState,
                              subjectId: widget.subject.id,
                              subjectName: widget.subject.name,
                            ),
                          ),
                        );
                      },
                    ),
                    ActionChip(
                      avatar: const Icon(Icons.assignment_outlined, size: 18),
                      label: Text(i18n.t('files.subjectAssignments')),
                      onPressed: () {
                        Haptics.selection();
                        Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => AssignmentsScreen(
                              appState: widget.appState,
                              subjectId: widget.subject.id,
                              subjectName: widget.subject.name,
                            ),
                          ),
                        );
                      },
                    ),
                    if (_hasInternalMail)
                      ActionChip(
                        avatar: Badge(
                          isLabelVisible: _internalMailUnread > 0,
                          label: Text(_internalMailUnread > 99 ? '99+' : '$_internalMailUnread'),
                          child: const Icon(Icons.mail_outline, size: 18),
                        ),
                        label: Text(i18n.t('files.subjectInternalMail')),
                        onPressed: () async {
                          Haptics.selection();
                          await Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => InternalMailScreen(
                                appState: widget.appState,
                                subjectId: widget.subject.id,
                                subjectName: widget.subject.name,
                              ),
                            ),
                          );
                          if (mounted) {
                            _loadInternalMailStatus();
                          }
                        },
                      ),
                    if (_citasUrl != null)
                      ActionChip(
                        avatar: const Icon(Icons.event_available_outlined, size: 18),
                        label: Text(i18n.t('files.subjectCitas')),
                        onPressed: _openCitas,
                      ),
                  ],
                ),
              ),
            ),
            // Breadcrumbs
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              child: Row(
                children: [
                  ActionChip(
                    label: Text(i18n.t('files.rootCrumb')),
                    onPressed: () => _loadDir(''),
                  ),
                  for (int idx = 0; idx < parts.length; idx++) ...[
                    const Icon(Icons.chevron_right, size: 18),
                    ActionChip(
                      label: Text(parts[idx]),
                      onPressed: () => _loadDir(parts.sublist(0, idx + 1).join('/')),
                    ),
                  ],
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 2, 16, 8),
              child: TextField(
                onChanged: (v) => setState(() => _search = v.trim()),
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: i18n.t('files.searchInFolder'),
                  isDense: true,
                  border: const OutlineInputBorder(),
                ),
              ),
            ),
            Expanded(
              child: RefreshIndicator(
                onRefresh: () => _loadDir(_relPath),
                child: _loading
                    ? const Center(child: CircularProgressIndicator())
                    : _error != null
                        ? ListView(
                            children: [
                              Padding(
                                padding: const EdgeInsets.all(24),
                                child: Text(_error!, style: const TextStyle(color: Colors.redAccent)),
                              ),
                            ],
                          )
                        : items.isEmpty
                            ? ListView(
                                children: [
                                  Padding(
                                    padding: const EdgeInsets.all(32),
                                    child: Center(child: Text(i18n.t('files.emptyFolder'))),
                                  ),
                                ],
                              )
                            : ListView.separated(
                                itemCount: items.length,
                                separatorBuilder: (_, __) => const Divider(height: 1),
                                itemBuilder: (ctx, i) {
                                  final item = items[i];
                                  final parsedDate = DateTime.tryParse(item.lastModified ?? '');
                                  final dateStr = parsedDate != null
                                      ? DateFormat.yMMMd().format(parsedDate.toLocal())
                                      : '';
                                  final meta = item.isDir
                                      ? i18n.t('files.typeFolder')
                                      : '${item.extension.toUpperCase()} · ${formatFileSize(item.size)}${dateStr.isNotEmpty ? ' · $dateStr' : ''}';
                                  return ListTile(
                                    leading: Icon(
                                      _iconForItem(item),
                                      color: item.isDir ? Theme.of(context).colorScheme.primary : null,
                                    ),
                                    title: Text(item.name, maxLines: 2, overflow: TextOverflow.ellipsis),
                                    subtitle: Text(meta, maxLines: 1, overflow: TextOverflow.ellipsis),
                                    trailing: IconButton(
                                      icon: const Icon(Icons.more_vert),
                                      onPressed: () => _showItemSheet(item),
                                    ),
                                    onTap: () {
                                      Haptics.light();
                                      _openItem(item);
                                    },
                                    onLongPress: () => _showItemSheet(item),
                                  );
                                },
                              ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class FilePreviewScreen extends StatelessWidget {
  final AppState appState;
  final String fileName;
  final String localPath;
  final bool isImage;

  const FilePreviewScreen({
    super.key,
    required this.appState,
    required this.fileName,
    required this.localPath,
    required this.isImage,
  });

  @override
  Widget build(BuildContext context) {
    final i18n = appState.i18n;
    return Scaffold(
      appBar: AppBar(
        title: Text(fileName, maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            icon: const Icon(Icons.open_in_new),
            tooltip: i18n.t('files.openExternal'),
            onPressed: () => OpenFilex.open(localPath),
          ),
        ],
      ),
      body: isImage
          ? InteractiveViewer(
              minScale: 0.5,
              maxScale: 6,
              child: Center(child: Image.file(File(localPath))),
            )
          : FutureBuilder<String>(
              future: File(localPath).readAsString(),
              builder: (ctx, snap) {
                if (!snap.hasData) return const Center(child: CircularProgressIndicator());
                return SingleChildScrollView(
                  padding: const EdgeInsets.all(16),
                  child: SelectableText(
                    snap.data!,
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
                  ),
                );
              },
            ),
    );
  }
}

class _EditSubjectsScreen extends StatefulWidget {
  final AppState appState;
  const _EditSubjectsScreen({required this.appState});

  @override
  State<_EditSubjectsScreen> createState() => _EditSubjectsScreenState();
}

class _EditSubjectsScreenState extends State<_EditSubjectsScreen> {
  late List<Subject> _draft;
  late Map<int, bool> _hidden;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _draft = List<Subject>.from(widget.appState.allSubjects);
    _hidden = {for (final s in _draft) s.id: s.isHidden};
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      final prefs = <Map<String, dynamic>>[];
      for (int i = 0; i < _draft.length; i++) {
        final s = _draft[i];
        prefs.add({
          'id': s.id,
          'sort_order': i,
          'is_hidden': _hidden[s.id] ?? false,
        });
      }
      await widget.appState.updateSubjectPreferences(prefs);
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    return Scaffold(
      appBar: AppBar(
        title: Text(i18n.t('files.editSubjects')),
        actions: [
          TextButton(
            onPressed: _saving ? null : _save,
            child: _saving
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : Text(i18n.t('common.save')),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 8),
            child: Text(
              i18n.t('files.editSubjectsHint'),
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          Expanded(
            child: ReorderableListView.builder(
              itemCount: _draft.length,
              onReorderItem: (oldIndex, newIndex) {
                Haptics.selection();
                setState(() {
                  final item = _draft.removeAt(oldIndex);
                  _draft.insert(newIndex, item);
                });
              },
              itemBuilder: (ctx, idx) {
                final s = _draft[idx];
                final isHidden = _hidden[s.id] ?? false;
                return ListTile(
                  key: ValueKey(s.id),
                  leading: ReorderableDragStartListener(
                    index: idx,
                    child: const Icon(Icons.drag_handle),
                  ),
                  title: Text(
                    s.name,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: isHidden ? Theme.of(context).disabledColor : null,
                    ),
                  ),
                  subtitle: Text(s.code),
                  trailing: IconButton(
                    icon: Icon(
                      isHidden ? Icons.visibility_off_outlined : Icons.visibility_outlined,
                      color: isHidden ? Theme.of(context).disabledColor : null,
                    ),
                    onPressed: () {
                      Haptics.light();
                      setState(() => _hidden[s.id] = !isHidden);
                    },
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
