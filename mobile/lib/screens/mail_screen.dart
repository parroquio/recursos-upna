import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:open_filex/open_filex.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../i18n/app_i18n.dart';
import '../models/models.dart';
import '../services/haptics.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';
import 'files_screen.dart';

String _extractSenderName(String fromAddr, AppI18n i18n) {
  if (fromAddr.trim().isEmpty) return i18n.t('mail.unknownSender');
  final m = RegExp(r'^(.+?)\s*<[^>]+>$').firstMatch(fromAddr);
  if (m != null && m.group(1)!.trim().isNotEmpty) {
    return m.group(1)!.trim().replaceAll(RegExp(r'''^["']|["']$'''), '');
  }
  return fromAddr.trim();
}

String _extractEmail(String addr) {
  final m = RegExp(r'<([^>]+)>').firstMatch(addr);
  return (m != null ? m.group(1)! : addr).trim();
}

String _folderLabel(MailFolder f, AppI18n i18n) {
  final lower = f.name.toLowerCase();
  final attrs = f.attributes.toLowerCase();
  if (lower == 'inbox') return i18n.t('mail.folderInbox');
  if (attrs.contains('sent') || lower.contains('sent') || lower.contains('enviado')) {
    return i18n.t('mail.folderSent');
  }
  if (attrs.contains('drafts') || lower.contains('draft') || lower.contains('borrador')) {
    return i18n.t('mail.folderDrafts');
  }
  if (attrs.contains('junk') || lower.contains('spam') || lower.contains('junk')) {
    return i18n.t('mail.folderSpam');
  }
  if (attrs.contains('trash') || lower.contains('trash') || lower.contains('papelera') || lower.contains('deleted')) {
    return i18n.t('mail.folderTrash');
  }
  if (attrs.contains('archive') || lower.contains('archiv')) {
    return i18n.t('mail.folderArchive');
  }
  return f.name;
}

IconData _folderIcon(MailFolder f) {
  final lower = f.name.toLowerCase();
  final attrs = f.attributes.toLowerCase();
  if (lower == 'inbox') return Icons.inbox_outlined;
  if (attrs.contains('sent') || lower.contains('sent') || lower.contains('enviado')) return Icons.send_outlined;
  if (attrs.contains('drafts') || lower.contains('draft') || lower.contains('borrador')) return Icons.drafts_outlined;
  if (attrs.contains('junk') || lower.contains('spam') || lower.contains('junk')) return Icons.report_outlined;
  if (attrs.contains('trash') || lower.contains('trash') || lower.contains('papelera') || lower.contains('deleted')) {
    return Icons.delete_outline;
  }
  if (attrs.contains('archive') || lower.contains('archiv')) return Icons.archive_outlined;
  return Icons.folder_outlined;
}

bool _isSystemFolder(MailFolder f) {
  final lower = f.name.toLowerCase();
  final attrs = f.attributes.toLowerCase();
  return lower == 'inbox' ||
      attrs.contains('sent') ||
      attrs.contains('drafts') ||
      attrs.contains('junk') ||
      attrs.contains('trash') ||
      lower.contains('sent') ||
      lower.contains('enviado') ||
      lower.contains('draft') ||
      lower.contains('borrador') ||
      lower.contains('spam') ||
      lower.contains('junk') ||
      lower.contains('trash') ||
      lower.contains('papelera') ||
      lower.contains('deleted');
}

bool _isTrash(String folderName, List<MailFolder> folders) {
  final f = folders.where((x) => x.name == folderName).firstOrNull;
  final lower = folderName.toLowerCase();
  final attrs = (f?.attributes ?? '').toLowerCase();
  return attrs.contains('trash') || lower.contains('trash') || lower.contains('papelera') || lower.contains('deleted');
}

class MailScreen extends StatefulWidget {
  final AppState appState;
  const MailScreen({super.key, required this.appState});

  @override
  State<MailScreen> createState() => MailScreenState();
}

class MailScreenState extends State<MailScreen> {
  bool _initialized = false;
  bool _loading = false;
  bool _showLoadingIndicator = false;
  Timer? _loadingIndicatorTimer;
  int _lastMailRevision = 0;
  MailAccountInfo? _account;
  List<MailFolder> _folders = [];
  String _activeFolder = 'INBOX';
  List<MailSummary> _messages = [];
  String _search = '';
  bool _unreadOnly = false;
  final Set<int> _selectedUids = {};

  @override
  void initState() {
    super.initState();
    _lastMailRevision = widget.appState.mailRevision;
    widget.appState.addListener(_onAppStateChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) => _initMail());
  }

  @override
  void dispose() {
    _loadingIndicatorTimer?.cancel();
    widget.appState.removeListener(_onAppStateChanged);
    super.dispose();
  }

  void _onAppStateChanged() {
    if (!mounted) return;
    if (widget.appState.mailRevision != _lastMailRevision) {
      _lastMailRevision = widget.appState.mailRevision;
      unawaited(reloadFromCache());
    }
  }

  Future<void> reloadFromCache() async {
    if (!mounted) return;
    await _loadFolders(false);
    await _loadMessages(_activeFolder, false);
  }

  Future<void> _openMessage(MailSummary m) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => MailReaderScreen(
          appState: widget.appState,
          summary: m,
          account: _account,
          folders: _folders,
        ),
      ),
    );
    if (!mounted) return;
    if (changed == true) {
      await _loadMessages(_activeFolder, false);
      await _loadFolders(false);
    } else {
      setState(() => m.isSeen = true);
      unawaited(_loadFolders(false));
    }
  }

  Future<void> handleNotificationOpen({int? uid}) async {
    if (!mounted) return;
    if (_activeFolder != 'INBOX') {
      setState(() {
        _activeFolder = 'INBOX';
        _selectedUids.clear();
      });
    }
    await _loadFolders(false);
    await _loadMessages('INBOX', false);
    if (!mounted) return;

    if (uid != null) {
      MailSummary? target = _messages.where((m) => m.uid == uid).firstOrNull;
      if (target == null) {
        await _loadMessages('INBOX', true);
        if (!mounted) return;
        target = _messages.where((m) => m.uid == uid).firstOrNull;
      } else {
        unawaited(_loadMessages('INBOX', true));
      }
      unawaited(_loadFolders(true));
      if (target != null && mounted) {
        await _openMessage(target);
      }
    } else {
      unawaited(_loadFolders(true));
      unawaited(_loadMessages('INBOX', true));
    }
  }

  Future<void> _initMail() async {
    if (_initialized) return;
    _initialized = true;
    await _ensureMailProfileConfigured();
    try {
      final acc = await RustBridge.invoke('mail_get_account_info') as Map<String, dynamic>;
      _account = MailAccountInfo.fromJson(acc);
    } catch (_) {}
    await _loadFolders(false);
    await _loadMessages(_activeFolder, false);
    unawaited(_loadFolders(true));
    unawaited(_loadMessages(_activeFolder, true));
  }

  Future<void> _ensureMailProfileConfigured() async {
    final s = widget.appState.settings;
    if (s == null) return;
    if (s.mailFirstName.trim().isNotEmpty && s.mailLastName.trim().isNotEmpty) return;

    final i18n = widget.appState.i18n;
    final firstCtrl = TextEditingController(text: s.mailFirstName);
    final lastCtrl = TextEditingController(text: s.mailLastName);
    final domain = detectMailDomain(s.username);
    final local = s.username.trim().split('@').first.trim();

    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlg) {
          final fullName = '${firstCtrl.text.trim()} ${lastCtrl.text.trim()}'.trim();
          final email = '$local@$domain';
          final preview = fullName.isNotEmpty ? '$fullName <$email>' : email;
          return AlertDialog(
            title: Text(i18n.t('onboarding.title')),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(i18n.t('onboarding.subtitle'), style: Theme.of(ctx).textTheme.bodySmall),
                  const SizedBox(height: 12),
                  TextField(
                    controller: firstCtrl,
                    onChanged: (_) => setDlg(() {}),
                    decoration: InputDecoration(
                      labelText: i18n.t('onboarding.firstName'),
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: lastCtrl,
                    onChanged: (_) => setDlg(() {}),
                    decoration: InputDecoration(
                      labelText: i18n.t('onboarding.lastName'),
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(i18n.t('onboarding.senderPreview'), style: Theme.of(ctx).textTheme.labelSmall),
                  const SizedBox(height: 4),
                  Text(preview, style: const TextStyle(fontWeight: FontWeight.bold)),
                ],
              ),
            ),
            actions: [
              FilledButton(
                onPressed: firstCtrl.text.trim().isEmpty || lastCtrl.text.trim().isEmpty
                    ? null
                    : () async {
                        await widget.appState.saveSettings(
                          s.copyWith(
                            mailFirstName: firstCtrl.text.trim(),
                            mailLastName: lastCtrl.text.trim(),
                          ),
                        );
                        if (ctx.mounted) Navigator.of(ctx).pop();
                      },
                child: Text(i18n.t('onboarding.saveAndEnter')),
              ),
            ],
          );
        },
      ),
    );
  }

  Future<void> _loadFolders(bool refresh) async {
    try {
      final raw = await RustBridge.invoke('mail_list_folders', {'refresh': refresh}) as List;
      if (!mounted) return;
      final parsed = raw.map((e) => MailFolder.fromJson(e as Map<String, dynamic>)).toList();
      setState(() => _folders = parsed);
      final inbox = parsed.where((f) => f.name.toLowerCase() == 'inbox').firstOrNull;
      if (inbox != null) widget.appState.setMailUnreadCount(inbox.unreadCount);
    } catch (_) {}
  }

  Future<void> _loadMessages(String folder, bool refresh) async {
    if (refresh) {
      _loadingIndicatorTimer?.cancel();
      if (mounted) {
        setState(() {
          _loading = true;
          _showLoadingIndicator = false;
        });
      }
      _loadingIndicatorTimer = Timer(const Duration(seconds: 2), () {
        if (mounted && _loading) {
          setState(() => _showLoadingIndicator = true);
        }
      });
    }
    try {
      final res = await RustBridge.invoke('mail_list_messages', {
        'folder': folder,
        'refresh': refresh,
      }) as Map<String, dynamic>;
      if (!mounted) return;
      if (_activeFolder == folder) {
        final msgs = ((res['messages'] as List?) ?? [])
            .map((e) => MailSummary.fromJson(e as Map<String, dynamic>))
            .toList();
        setState(() {
          _messages = msgs;
          _selectedUids.removeWhere((u) => !msgs.any((m) => m.uid == u));
        });
      }
      if (folder.toLowerCase() == 'inbox') {
        widget.appState.setMailUnreadCount((res['unread_count'] ?? 0) as int);
      }
    } catch (e) {
      if (refresh && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (refresh) _loadingIndicatorTimer?.cancel();
      if (mounted) {
        setState(() {
          _loading = false;
          _showLoadingIndicator = false;
        });
      }
    }
  }

  Future<void> _setFlags(List<int> uids, {bool? seen, bool? flagged}) async {
    if (uids.isEmpty) return;
    try {
      await RustBridge.invoke('mail_set_flags_batch', {
        'folder': _activeFolder,
        'uids': uids,
        'seen': seen,
        'flagged': flagged,
      });
      setState(() {
        for (final m in _messages) {
          if (uids.contains(m.uid)) {
            if (seen != null) m.isSeen = seen;
            if (flagged != null) m.isFlagged = flagged;
          }
        }
        _selectedUids.clear();
      });
      unawaited(_loadFolders(false));
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _deleteMessages(List<int> uids) async {
    if (uids.isEmpty) return;
    final i18n = widget.appState.i18n;
    final permanent = _isTrash(_activeFolder, _folders);
    if (permanent) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(i18n.t('mail.deletePermanent')),
          content: Text(i18n.t('mail.deletePermanentConfirm')),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(i18n.t('common.cancel'))),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              style: FilledButton.styleFrom(backgroundColor: Colors.red),
              child: Text(i18n.t('mail.delete')),
            ),
          ],
        ),
      );
      if (ok != true) return;
    }
    try {
      await RustBridge.invoke('mail_delete_messages', {
        'folder': _activeFolder,
        'uids': uids,
        'permanent': permanent,
      });
      setState(() {
        _messages.removeWhere((m) => uids.contains(m.uid));
        _selectedUids.removeAll(uids);
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(i18n.t('mail.deleted'))));
      }
      unawaited(_loadFolders(false));
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _moveMessages(List<int> uids) async {
    final i18n = widget.appState.i18n;
    final others = _folders.where((f) => f.name != _activeFolder).toList();
    final target = await showModalBottomSheet<MailFolder>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(title: Text(i18n.t('mail.moveTo'), style: const TextStyle(fontWeight: FontWeight.bold))),
            const Divider(height: 1),
            for (final f in others)
              ListTile(
                leading: Icon(_folderIcon(f)),
                title: Text(_folderLabel(f, i18n)),
                onTap: () => Navigator.pop(ctx, f),
              ),
          ],
        ),
      ),
    );
    if (target == null) return;
    try {
      await RustBridge.invoke('mail_move_messages', {
        'from_folder': _activeFolder,
        'to_folder': target.name,
        'uids': uids,
      });
      setState(() {
        _messages.removeWhere((m) => uids.contains(m.uid));
        _selectedUids.removeAll(uids);
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(i18n.t('mail.movedTo', {'folder': _folderLabel(target, i18n)}))),
        );
      }
      unawaited(_loadFolders(false));
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    }
  }

  Future<void> _promptCreateFolder() async {
    final i18n = widget.appState.i18n;
    final ctrl = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(i18n.t('mail.newFolder')),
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
      final raw = await RustBridge.invoke('mail_create_folder', {'folder_name': name}) as List;
      if (mounted) {
        setState(() => _folders = raw.map((e) => MailFolder.fromJson(e as Map<String, dynamic>)).toList());
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      }
    }
  }

  Future<void> _promptFolderActions(MailFolder folder) async {
    final i18n = widget.appState.i18n;
    final isSys = _isSystemFolder(folder);
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(title: Text(_folderLabel(folder, i18n), style: const TextStyle(fontWeight: FontWeight.bold))),
            const Divider(height: 1),
            ListTile(
              leading: const Icon(Icons.mark_email_read_outlined),
              title: Text(i18n.t('mail.markAllRead')),
              onTap: () async {
                Navigator.pop(ctx);
                await RustBridge.invoke('mail_mark_folder_all_read', {'folder': folder.name});
                await _loadFolders(false);
                if (_activeFolder == folder.name) await _loadMessages(folder.name, false);
              },
            ),
            if (!isSys) ...[
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: Text(i18n.t('mail.renameFolder')),
                onTap: () async {
                  Navigator.pop(ctx);
                  final ctrl = TextEditingController(text: folder.name);
                  final next = await showDialog<String>(
                    context: context,
                    builder: (d) => AlertDialog(
                      title: Text(i18n.t('mail.renameFolder')),
                      content: TextField(controller: ctrl, autofocus: true, decoration: const InputDecoration(border: OutlineInputBorder())),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(d), child: Text(i18n.t('common.cancel'))),
                        FilledButton(onPressed: () => Navigator.pop(d, ctrl.text.trim()), child: Text(i18n.t('common.save'))),
                      ],
                    ),
                  );
                  if (next != null && next.isNotEmpty && next != folder.name) {
                    final raw = await RustBridge.invoke('mail_rename_folder', {'old_name': folder.name, 'new_name': next}) as List;
                    if (mounted) {
                      setState(() {
                        _folders = raw.map((e) => MailFolder.fromJson(e as Map<String, dynamic>)).toList();
                        if (_activeFolder == folder.name) _activeFolder = next;
                      });
                    }
                  }
                },
              ),
              ListTile(
                leading: const Icon(Icons.delete_outline, color: Colors.red),
                title: Text(i18n.t('mail.deleteFolder'), style: const TextStyle(color: Colors.red)),
                onTap: () async {
                  Navigator.pop(ctx);
                  final ok = await showDialog<bool>(
                    context: context,
                    builder: (d) => AlertDialog(
                      title: Text(i18n.t('mail.deleteFolder')),
                      content: Text(i18n.t('mail.deleteFolderConfirm', {'name': folder.name})),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(d, false), child: Text(i18n.t('common.cancel'))),
                        FilledButton(
                          onPressed: () => Navigator.pop(d, true),
                          style: FilledButton.styleFrom(backgroundColor: Colors.red),
                          child: Text(i18n.t('mail.delete')),
                        ),
                      ],
                    ),
                  );
                  if (ok == true) {
                    final raw = await RustBridge.invoke('mail_delete_folder', {'folder_name': folder.name}) as List;
                    if (mounted) {
                      setState(() {
                        _folders = raw.map((e) => MailFolder.fromJson(e as Map<String, dynamic>)).toList();
                        if (_activeFolder == folder.name) _activeFolder = 'INBOX';
                      });
                      await _loadMessages(_activeFolder, false);
                    }
                  }
                },
              ),
            ],
          ],
        ),
      ),
    );
  }

  List<MailSummary> get _visibleMessages {
    final q = _search.toLowerCase();
    return _messages.where((m) {
      if (_unreadOnly && m.isSeen) return false;
      if (q.isEmpty) return true;
      return m.subject.toLowerCase().contains(q) ||
          m.fromAddr.toLowerCase().contains(q) ||
          m.snippet.toLowerCase().contains(q);
    }).toList();
  }

  String _shortDate(MailSummary m) {
    DateTime? d = DateTime.tryParse(m.dateRaw ?? '');
    if (d == null && m.dateTs > 0) {
      d = DateTime.fromMillisecondsSinceEpoch(m.dateTs * 1000);
    }
    if (d == null) return '';
    final local = d.toLocal();
    final now = DateTime.now();
    if (local.year == now.year && local.month == now.month && local.day == now.day) {
      return DateFormat.Hm().format(local);
    }
    if (local.year == now.year) {
      return DateFormat.MMMd().format(local);
    }
    return DateFormat('dd/MM/yy').format(local);
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final activeFolderObj = _folders.where((f) => f.name == _activeFolder).firstOrNull;
    final folderTitle = activeFolderObj != null ? _folderLabel(activeFolderObj, i18n) : _activeFolder;
    final visible = _visibleMessages;
    final selecting = _selectedUids.isNotEmpty;

    return Scaffold(
      appBar: selecting
          ? AppBar(
              leading: IconButton(
                icon: const Icon(Icons.close),
                onPressed: () => setState(() => _selectedUids.clear()),
              ),
              title: Text(i18n.t('mail.selectedCount', {'count': _selectedUids.length})),
              actions: [
                IconButton(
                  icon: const Icon(Icons.mark_email_read_outlined),
                  tooltip: i18n.t('mail.markRead'),
                  onPressed: () => _setFlags(_selectedUids.toList(), seen: true),
                ),
                IconButton(
                  icon: const Icon(Icons.drive_file_move_outlined),
                  tooltip: i18n.t('mail.moveTo'),
                  onPressed: () => _moveMessages(_selectedUids.toList()),
                ),
                IconButton(
                  icon: const Icon(Icons.delete_outline),
                  tooltip: i18n.t('mail.delete'),
                  onPressed: () => _deleteMessages(_selectedUids.toList()),
                ),
              ],
            )
          : AppBar(
              title: Text(folderTitle),
              actions: [
                FilterChip(
                  label: Text(i18n.t('mail.unreadOnly')),
                  selected: _unreadOnly,
                  onSelected: (v) {
                    Haptics.selection();
                    setState(() => _unreadOnly = v);
                  },
                ),
                IconButton(
                  icon: const Icon(Icons.refresh),
                  onPressed: () {
                    _loadFolders(true);
                    _loadMessages(_activeFolder, true);
                  },
                ),
              ],
            ),
      drawer: Drawer(
        child: SafeArea(
          child: Column(
            children: [
              ListTile(
                title: Text(i18n.t('mail.folders'), style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                subtitle: _account != null ? Text(_account!.senderEmail, maxLines: 1, overflow: TextOverflow.ellipsis) : null,
                trailing: IconButton(icon: const Icon(Icons.create_new_folder_outlined), onPressed: _promptCreateFolder),
              ),
              const Divider(height: 1),
              Expanded(
                child: ListView(
                  children: [
                    for (final f in _folders)
                      ListTile(
                        leading: Icon(_folderIcon(f)),
                        title: Text(_folderLabel(f, i18n)),
                        selected: f.name == _activeFolder,
                        trailing: f.unreadCount > 0 ? Badge(label: Text('${f.unreadCount}')) : null,
                        onTap: () {
                          Navigator.pop(context);
                          setState(() {
                            _activeFolder = f.name;
                            _selectedUids.clear();
                          });
                          _loadMessages(f.name, false);
                          _loadMessages(f.name, true);
                        },
                        onLongPress: () => _promptFolderActions(f),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
      floatingActionButton: FloatingActionButton.extended(
        icon: const Icon(Icons.edit),
        label: Text(i18n.t('mail.compose')),
        onPressed: () {
          Haptics.medium();
          Navigator.of(context).push(
            MaterialPageRoute(
              builder: (_) => MailComposeScreen(appState: widget.appState, account: _account),
            ),
          );
        },
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: TextField(
              onChanged: (v) => setState(() => _search = v.trim()),
              decoration: InputDecoration(
                prefixIcon: const Icon(Icons.search),
                hintText: i18n.t('mail.searchHint'),
                isDense: true,
                border: const OutlineInputBorder(),
              ),
            ),
          ),
          if (_showLoadingIndicator) const LinearProgressIndicator(),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async {
                await _loadFolders(true);
                await _loadMessages(_activeFolder, true);
              },
              child: visible.isEmpty
                  ? ListView(
                      children: [
                        Padding(
                          padding: const EdgeInsets.all(32),
                          child: Center(child: Text(i18n.t('mail.emptyList'))),
                        ),
                      ],
                    )
                  : ListView.separated(
                      itemCount: visible.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (ctx, i) {
                        final m = visible[i];
                        final isSelected = _selectedUids.contains(m.uid);
                        return ListTile(
                          selected: isSelected,
                          leading: GestureDetector(
                            onTap: () {
                              setState(() {
                                if (isSelected) {
                                  _selectedUids.remove(m.uid);
                                } else {
                                  _selectedUids.add(m.uid);
                                }
                              });
                            },
                            child: CircleAvatar(
                              child: isSelected
                                  ? const Icon(Icons.check)
                                  : Text(_extractSenderName(m.fromAddr, i18n).characters.first.toUpperCase()),
                            ),
                          ),
                          title: Row(
                            children: [
                              Expanded(
                                child: Text(
                                  _extractSenderName(m.fromAddr, i18n),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontWeight: m.isSeen ? FontWeight.normal : FontWeight.bold),
                                ),
                              ),
                              Text(_shortDate(m), style: Theme.of(context).textTheme.bodySmall),
                            ],
                          ),
                          subtitle: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      m.subject.isEmpty ? i18n.t('mail.noSubject') : m.subject,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontWeight: m.isSeen ? FontWeight.normal : FontWeight.w600),
                                    ),
                                  ),
                                  if (m.hasAttachments) const Icon(Icons.attach_file, size: 15),
                                  if (m.isFlagged) const Icon(Icons.star, size: 15, color: Colors.amber),
                                ],
                              ),
                              if (m.snippet.isNotEmpty)
                                Text(m.snippet, maxLines: 1, overflow: TextOverflow.ellipsis),
                            ],
                          ),
                          onLongPress: () {
                            Haptics.medium();
                            setState(() {
                              if (isSelected) {
                                _selectedUids.remove(m.uid);
                              } else {
                                _selectedUids.add(m.uid);
                              }
                            });
                          },
                          onTap: () async {
                            Haptics.light();
                            if (selecting) {
                              setState(() {
                                if (isSelected) {
                                  _selectedUids.remove(m.uid);
                                } else {
                                  _selectedUids.add(m.uid);
                                }
                              });
                              return;
                            }
                            await _openMessage(m);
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

class MailReaderScreen extends StatefulWidget {
  final AppState appState;
  final MailSummary summary;
  final MailAccountInfo? account;
  final List<MailFolder> folders;

  const MailReaderScreen({
    super.key,
    required this.appState,
    required this.summary,
    required this.account,
    required this.folders,
  });

  @override
  State<MailReaderScreen> createState() => _MailReaderScreenState();
}

class _MailReaderScreenState extends State<MailReaderScreen> {
  MailDetail? _detail;
  bool _loading = true;
  String? _error;
  WebViewController? _webCtrl;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final raw = await RustBridge.invoke('mail_get_message', {
        'folder': widget.summary.folder,
        'uid': widget.summary.uid,
        'mark_seen': true,
      }) as Map<String, dynamic>;
      final detail = MailDetail.fromJson(raw);
      WebViewController? ctrl;
      if (detail.bodyHtml != null && detail.bodyHtml!.trim().isNotEmpty) {
        ctrl = WebViewController()
          ..setJavaScriptMode(JavaScriptMode.disabled)
          ..setNavigationDelegate(
            NavigationDelegate(
              onNavigationRequest: (req) {
                final uri = Uri.tryParse(req.url);
                if (uri != null && (uri.scheme == 'http' || uri.scheme == 'https' || uri.scheme == 'mailto')) {
                  launchUrl(uri, mode: LaunchMode.externalApplication);
                  return NavigationDecision.prevent;
                }
                return NavigationDecision.navigate;
              },
            ),
          )
          ..loadHtmlString('''<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>body{font-family:sans-serif;font-size:15px;line-height:1.5;color:#1f2328;background:#fff;margin:14px;word-break:break-word;}img{max-width:100%;height:auto;}a{color:#e32526;}</style>
</head><body>${detail.bodyHtml}</body></html>''');
      }
      if (!mounted) return;
      setState(() {
        _detail = detail;
        _webCtrl = ctrl;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  void _openCompose({required String mode}) {
    final d = _detail;
    if (d == null) return;
    final i18n = widget.appState.i18n;
    final s = d.summary;
    final dateStr = s.dateRaw ?? '';

    if (mode == 'reply') {
      final subj = RegExp(r'^re:', caseSensitive: false).hasMatch(s.subject) ? s.subject : 'Re: ${s.subject}';
      final body = '\n\n${i18n.t('mail.quoteHeader', {'date': dateStr, 'from': s.fromAddr})}\n${d.bodyText ?? ''}';
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => MailComposeScreen(
          appState: widget.appState,
          account: widget.account,
          initialTo: _extractEmail(s.fromAddr),
          initialSubject: subj,
          initialBody: body,
          inReplyTo: s.messageId,
        ),
      ));
    } else if (mode == 'reply_all') {
      final myEmail = (widget.account?.senderEmail ?? '').toLowerCase();
      final to = _extractEmail(s.fromAddr);
      final ccList = '${s.toAddr}, ${s.ccAddr}'
          .split(',')
          .map(_extractEmail)
          .where((a) => a.isNotEmpty && a.toLowerCase() != myEmail && a != to)
          .toSet()
          .join(', ');
      final subj = RegExp(r'^re:', caseSensitive: false).hasMatch(s.subject) ? s.subject : 'Re: ${s.subject}';
      final body = '\n\n${i18n.t('mail.quoteHeader', {'date': dateStr, 'from': s.fromAddr})}\n${d.bodyText ?? ''}';
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => MailComposeScreen(
          appState: widget.appState,
          account: widget.account,
          initialTo: to,
          initialCc: ccList,
          initialSubject: subj,
          initialBody: body,
          inReplyTo: s.messageId,
        ),
      ));
    } else {
      final subj = RegExp(r'^fwd:', caseSensitive: false).hasMatch(s.subject) ? s.subject : 'Fwd: ${s.subject}';
      final hdr = i18n.t('mail.forwardHeader', {
        'from': s.fromAddr,
        'date': dateStr,
        'subject': s.subject,
        'to': s.toAddr,
      });
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => MailComposeScreen(
          appState: widget.appState,
          account: widget.account,
          initialSubject: subj,
          initialBody: '\n\n$hdr\n\n${d.bodyText ?? ''}',
        ),
      ));
    }
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final sum = _detail?.summary ?? widget.summary;

    return Scaffold(
      appBar: AppBar(
        actions: [
          IconButton(
            icon: Icon(sum.isFlagged ? Icons.star : Icons.star_outline, color: sum.isFlagged ? Colors.amber : null),
            onPressed: () async {
              final next = !sum.isFlagged;
              await RustBridge.invoke('mail_set_flags_batch', {
                'folder': sum.folder,
                'uids': [sum.uid],
                'seen': null,
                'flagged': next,
              });
              setState(() => sum.isFlagged = next);
            },
          ),
          IconButton(
            icon: const Icon(Icons.delete_outline),
            onPressed: () async {
              final permanent = _isTrash(sum.folder, widget.folders);
              await RustBridge.invoke('mail_delete_messages', {
                'folder': sum.folder,
                'uids': [sum.uid],
                'permanent': permanent,
              });
              if (context.mounted) Navigator.of(context).pop(true);
            },
          ),
          PopupMenuButton<String>(
            onSelected: (m) => _openCompose(mode: m),
            itemBuilder: (_) => [
              PopupMenuItem(value: 'reply', child: Text(i18n.t('mail.reply'))),
              PopupMenuItem(value: 'reply_all', child: Text(i18n.t('mail.replyAll'))),
              PopupMenuItem(value: 'forward', child: Text(i18n.t('mail.forward'))),
            ],
          ),
        ],
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  sum.subject.isEmpty ? i18n.t('mail.noSubject') : sum.subject,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                Text('${i18n.t('mail.from')}: ${sum.fromAddr}', style: Theme.of(context).textTheme.bodySmall),
                Text('${i18n.t('mail.to')}: ${sum.toAddr}', style: Theme.of(context).textTheme.bodySmall),
                if (sum.ccAddr.isNotEmpty)
                  Text('${i18n.t('mail.cc')}: ${sum.ccAddr}', style: Theme.of(context).textTheme.bodySmall),
              ],
            ),
          ),
          if (_detail != null && _detail!.attachments.isNotEmpty)
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Row(
                children: [
                  for (final att in _detail!.attachments)
                    Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ActionChip(
                        avatar: const Icon(Icons.attach_file, size: 16),
                        label: Text('${att.filename} (${formatFileSize(att.size)})'),
                        onPressed: () async {
                          final messenger = ScaffoldMessenger.of(context);
                          messenger.showSnackBar(
                            SnackBar(content: Text(i18n.t('files.downloading', {'name': att.filename}))),
                          );
                          try {
                            final dir = await getMobileDownloadRoot();
                            final path = await RustBridge.invoke('mail_download_attachment', {
                              'folder': sum.folder,
                              'uid': sum.uid,
                              'attachment_index': att.index,
                              'dest_dir': dir,
                            }) as String;
                            await OpenFilex.open(path);
                          } catch (e) {
                            messenger.showSnackBar(
                              SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                            );
                          }
                        },
                      ),
                    ),
                ],
              ),
            ),
          const Divider(height: 1),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? Padding(padding: const EdgeInsets.all(16), child: Text(_error!, style: const TextStyle(color: Colors.redAccent)))
                    : _webCtrl != null
                        ? WebViewWidget(controller: _webCtrl!)
                        : SingleChildScrollView(
                            padding: const EdgeInsets.all(16),
                            child: SelectableText(
                              (_detail?.bodyText?.isNotEmpty ?? false)
                                  ? _detail!.bodyText!
                                  : i18n.t('mail.emptyBody'),
                            ),
                          ),
          ),
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.reply, size: 18),
                  label: Text(i18n.t('mail.reply')),
                  onPressed: () => _openCompose(mode: 'reply'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.forward, size: 18),
                  label: Text(i18n.t('mail.forward')),
                  onPressed: () => _openCompose(mode: 'forward'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class MailComposeScreen extends StatefulWidget {
  final AppState appState;
  final MailAccountInfo? account;
  final String initialTo;
  final String initialCc;
  final String initialSubject;
  final String initialBody;
  final String? inReplyTo;

  const MailComposeScreen({
    super.key,
    required this.appState,
    this.account,
    this.initialTo = '',
    this.initialCc = '',
    this.initialSubject = '',
    this.initialBody = '',
    this.inReplyTo,
  });

  @override
  State<MailComposeScreen> createState() => _MailComposeScreenState();
}

class _MailComposeScreenState extends State<MailComposeScreen> {
  late final TextEditingController _toCtrl;
  late final TextEditingController _ccCtrl;
  late final TextEditingController _subjectCtrl;
  late final TextEditingController _bodyCtrl;
  final List<String> _attachments = [];
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    _toCtrl = TextEditingController(text: widget.initialTo);
    _ccCtrl = TextEditingController(text: widget.initialCc);
    _subjectCtrl = TextEditingController(text: widget.initialSubject);

    var body = widget.initialBody;
    final s = widget.appState.settings;
    if (s != null && s.mailSignatureEnabled && s.mailSignature.trim().isNotEmpty) {
      final sigBlock = '\n\n--\n${s.mailSignature.trimRight()}';
      body = body.isNotEmpty ? '$sigBlock$body' : sigBlock;
    }
    _bodyCtrl = TextEditingController(text: body);
  }

  @override
  void dispose() {
    _toCtrl.dispose();
    _ccCtrl.dispose();
    _subjectCtrl.dispose();
    _bodyCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickAttachments() async {
    final res = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (res == null) return;
    setState(() {
      for (final f in res.files) {
        if (f.path != null) _attachments.add(f.path!);
      }
    });
  }

  Future<void> _send() async {
    if (_toCtrl.text.trim().isEmpty || _subjectCtrl.text.trim().isEmpty) return;
    setState(() => _sending = true);
    try {
      await RustBridge.invoke('mail_send_message', {
        'to': _toCtrl.text.trim(),
        'cc': _ccCtrl.text.trim(),
        'subject': _subjectCtrl.text.trim(),
        'body': _bodyCtrl.text,
        'in_reply_to': widget.inReplyTo,
        'attachment_paths': _attachments,
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(widget.appState.i18n.t('mail.sentToast'))),
        );
        Navigator.of(context).pop();
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    return Scaffold(
      appBar: AppBar(
        title: Text(i18n.t('mail.newMail')),
        actions: [
          IconButton(icon: const Icon(Icons.attach_file), onPressed: _pickAttachments),
          IconButton(
            icon: _sending
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.send),
            onPressed: _sending
                ? null
                : () {
                    Haptics.medium();
                    _send();
                  },
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (widget.account != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text('${i18n.t('mail.from')}: ${widget.account!.senderDisplay}', style: Theme.of(context).textTheme.bodySmall),
            ),
          TextField(
            controller: _toCtrl,
            decoration: InputDecoration(labelText: i18n.t('mail.to'), hintText: i18n.t('mail.toHint'), border: const OutlineInputBorder()),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _ccCtrl,
            decoration: InputDecoration(labelText: i18n.t('mail.cc'), hintText: i18n.t('mail.ccHint'), border: const OutlineInputBorder()),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _subjectCtrl,
            decoration: InputDecoration(labelText: i18n.t('mail.subject'), border: const OutlineInputBorder()),
          ),
          if (_attachments.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (int i = 0; i < _attachments.length; i++)
                  InputChip(
                    label: Text(_attachments[i].split(RegExp(r'[\\/]')).last),
                    onDeleted: () => setState(() => _attachments.removeAt(i)),
                  ),
              ],
            ),
          ],
          const SizedBox(height: 12),
          TextField(
            controller: _bodyCtrl,
            minLines: 10,
            maxLines: null,
            decoration: InputDecoration(
              hintText: i18n.t('mail.messageHint'),
              border: const OutlineInputBorder(),
            ),
          ),
        ],
      ),
    );
  }
}
