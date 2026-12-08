import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:open_filex/open_filex.dart';

import '../models/models.dart';
import '../services/haptics.dart';
import '../services/notifications_service.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';
import 'files_screen.dart';

class MiSitioScreen extends StatefulWidget {
  final AppState appState;
  const MiSitioScreen({super.key, required this.appState});

  @override
  State<MiSitioScreen> createState() => _MiSitioScreenState();
}

class _MiSitioScreenState extends State<MiSitioScreen> {
  String _relPath = '';
  String _search = '';
  String _sortKey = 'name';
  bool _sortAsc = true;
  bool _loading = true;
  bool _busy = false;
  String? _error;
  List<WebDavItem> _items = [];

  @override
  void initState() {
    super.initState();
    _loadDir('');
  }

  Future<void> _loadDir(String relPath) async {
    setState(() {
      _relPath = relPath;
      _loading = true;
      _error = null;
    });
    try {
      final raw = await RustBridge.invoke('misitio_list_dir', {'rel_path': relPath}) as List;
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
      final res = await RustBridge.invoke('misitio_preview_file', {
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
      final savedPath = await RustBridge.invoke('misitio_download_file', {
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
    final name = folderName.isEmpty ? 'MiSitio' : folderName;
    messenger.showSnackBar(SnackBar(content: Text(i18n.t('files.downloading', {'name': name}))));
    try {
      final destDir = await getMobileDownloadRoot();
      final summary = await RustBridge.invoke('misitio_download_folder', {
        'rel_path': relPath,
        'folder_name': name,
        'dest_dir': destDir,
      }) as Map<String, dynamic>;
      if (mounted) {
        messenger.showSnackBar(
          SnackBar(content: Text(i18n.t('files.folderDownloaded', {'count': summary['files_downloaded'] ?? 0}))),
        );
      }
    } catch (e) {
      if (mounted) {
        messenger.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _uploadFiles() async {
    final i18n = widget.appState.i18n;
    final picked = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (picked == null) return;
    final paths = picked.files.map((f) => f.path).whereType<String>().toList();
    if (paths.isEmpty) return;

    setState(() => _busy = true);
    try {
      final count = await RustBridge.invoke('misitio_upload_files', {
        'rel_path': _relPath,
        'local_paths': paths,
      }) as int;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(i18n.t('misitio.uploadedFiles', {'count': count}))),
        );
        await _loadDir(_relPath);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _uploadFolder() async {
    final i18n = widget.appState.i18n;
    final dirPath = await FilePicker.platform.getDirectoryPath();
    if (dirPath == null || dirPath.isEmpty) return;

    setState(() => _busy = true);
    try {
      final summary = await RustBridge.invoke('misitio_upload_folder', {
        'rel_path': _relPath,
        'local_dir': dirPath,
      }) as Map<String, dynamic>;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(i18n.t('misitio.uploadedFolder', {'count': summary['files_uploaded'] ?? 0}))),
        );
        await _loadDir(_relPath);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _createFolder() async {
    final i18n = widget.appState.i18n;
    final ctrl = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(i18n.t('misitio.newFolder')),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: InputDecoration(labelText: i18n.t('common.folderName'), border: const OutlineInputBorder()),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(i18n.t('common.cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text.trim()), child: Text(i18n.t('common.accept'))),
        ],
      ),
    );
    if (name == null || name.isEmpty) return;
    try {
      await RustBridge.invoke('misitio_create_folder', {
        'parent_rel_path': _relPath,
        'folder_name': name,
      });
      await _loadDir(_relPath);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _renameItem(WebDavItem item) async {
    final i18n = widget.appState.i18n;
    final ctrl = TextEditingController(text: item.name);
    final next = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(i18n.t('misitio.rename')),
        content: TextField(controller: ctrl, autofocus: true, decoration: const InputDecoration(border: OutlineInputBorder())),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(i18n.t('common.cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text.trim()), child: Text(i18n.t('common.save'))),
        ],
      ),
    );
    if (next == null || next.isEmpty || next == item.name) return;
    final parts = item.relPath.split('/').where((p) => p.isNotEmpty).toList();
    if (parts.isNotEmpty) parts.removeLast();
    final newRelPath = parts.isEmpty ? next : '${parts.join('/')}/$next';
    try {
      await RustBridge.invoke('misitio_rename_item', {
        'old_rel_path': item.relPath,
        'new_rel_path': newRelPath,
        'is_dir': item.isDir,
      });
      await _loadDir(_relPath);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _deleteItem(WebDavItem item) async {
    final i18n = widget.appState.i18n;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(i18n.t('misitio.delete')),
        content: Text(i18n.t('misitio.deleteConfirm', {'name': item.name})),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(i18n.t('common.cancel'))),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: FilledButton.styleFrom(backgroundColor: Colors.red),
            child: Text(i18n.t('misitio.delete')),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await RustBridge.invoke('misitio_delete_item', {
        'rel_path': item.relPath,
        'is_dir': item.isDir,
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(i18n.t('misitio.deleted', {'name': item.name}))),
        );
        await _loadDir(_relPath);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  void _showAddSheet() {
    Haptics.medium();
    final i18n = widget.appState.i18n;
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.upload_file),
              title: Text(i18n.t('misitio.uploadFiles')),
              onTap: () {
                Navigator.pop(ctx);
                _uploadFiles();
              },
            ),
            ListTile(
              leading: const Icon(Icons.drive_folder_upload),
              title: Text(i18n.t('misitio.uploadFolder')),
              onTap: () {
                Navigator.pop(ctx);
                _uploadFolder();
              },
            ),
            ListTile(
              leading: const Icon(Icons.create_new_folder_outlined),
              title: Text(i18n.t('misitio.newFolder')),
              onTap: () {
                Navigator.pop(ctx);
                _createFolder();
              },
            ),
          ],
        ),
      ),
    );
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
            ListTile(title: Text(item.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.bold))),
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
              leading: const Icon(Icons.edit_outlined),
              title: Text(i18n.t('misitio.rename')),
              onTap: () {
                Navigator.pop(ctx);
                _renameItem(item);
              },
            ),
            ListTile(
              leading: const Icon(Icons.copy),
              title: Text(i18n.t('files.copyName')),
              onTap: () {
                Navigator.pop(ctx);
                Clipboard.setData(ClipboardData(text: item.name));
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(i18n.t('files.nameCopied'))));
              },
            ),
            ListTile(
              leading: const Icon(Icons.delete_outline, color: Colors.red),
              title: Text(i18n.t('misitio.delete'), style: const TextStyle(color: Colors.red)),
              onTap: () {
                Haptics.heavy();
                Navigator.pop(ctx);
                _deleteItem(item);
              },
            ),
          ],
        ),
      ),
    );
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

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final parts = _relPath.split('/').where((p) => p.isNotEmpty).toList();
    final items = _filteredAndSorted;

    return Scaffold(
      appBar: AppBar(
        title: Text(i18n.t('nav.misitio')),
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
              final folderName = parts.isNotEmpty ? parts.last : 'MiSitio';
              _downloadFolder(_relPath, folderName);
            },
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton(
        onPressed: _busy ? null : _showAddSheet,
        child: const Icon(Icons.add),
      ),
      body: Column(
        children: [
          if (_busy) const LinearProgressIndicator(),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            child: Row(
              children: [
                ActionChip(label: Text(i18n.t('files.rootCrumb')), onPressed: () => _loadDir('')),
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
    );
  }
}
