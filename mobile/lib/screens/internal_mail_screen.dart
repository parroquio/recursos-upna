import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../i18n/app_i18n.dart';
import '../models/models.dart';
import '../services/haptics.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';

String _translateFolderTitle(String title, AppI18n i18n) {
  switch (title.trim().toLowerCase()) {
    case 'pvt_received':
      return i18n.t('internalMail.folderReceived');
    case 'pvt_sent':
      return i18n.t('internalMail.folderSent');
    case 'pvt_drafts':
      return i18n.t('internalMail.folderDrafts');
    case 'pvt_deleted':
      return i18n.t('internalMail.folderDeleted');
    case 'pvt_scheduler':
      return i18n.t('internalMail.folderScheduled');
    default:
      return title.isNotEmpty ? title : i18n.t('internalMail.folderReceived');
  }
}

class InternalMailScreen extends StatefulWidget {
  final AppState appState;
  final int subjectId;
  final String subjectName;
  final String? initialFolderUuid;
  final int? initialMessageId;

  const InternalMailScreen({
    super.key,
    required this.appState,
    required this.subjectId,
    required this.subjectName,
    this.initialFolderUuid,
    this.initialMessageId,
  });

  @override
  State<InternalMailScreen> createState() => _InternalMailScreenState();
}

class _InternalMailScreenState extends State<InternalMailScreen> {
  List<InternalMailFolder> _folders = [];
  String _activeFolderUuid = '';
  List<InternalMailMessage> _messages = [];
  bool _loading = true;
  String? _error;
  String _search = '';
  bool _initialMessageHandled = false;

  @override
  void initState() {
    super.initState();
    if (widget.initialFolderUuid != null && widget.initialFolderUuid!.isNotEmpty) {
      _activeFolderUuid = widget.initialFolderUuid!;
    }
    _initLoad();
  }

  Future<void> _initLoad() async {
    await _loadFolders(refresh: false);
    if (_activeFolderUuid.isNotEmpty) {
      await _loadMessages(_activeFolderUuid, refresh: false);
      _maybeOpenInitialMessage();
    }
    await _loadFolders(refresh: true);
    if (_activeFolderUuid.isNotEmpty) {
      await _loadMessages(_activeFolderUuid, refresh: true);
      _maybeOpenInitialMessage();
    }
  }

  void _maybeOpenInitialMessage() {
    if (_initialMessageHandled || widget.initialMessageId == null || !mounted) return;
    final target = _messages.where((m) => m.messageId == widget.initialMessageId).firstOrNull;
    if (target != null) {
      _initialMessageHandled = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _openMessage(target);
      });
    }
  }

  Future<void> _loadFolders({required bool refresh}) async {
    if (!mounted) return;
    try {
      final res = await RustBridge.invoke('internal_mail_list_folders', {
        'subject_id': widget.subjectId,
        'refresh': refresh,
      }) as Map<String, dynamic>;
      final parsed = ((res['folders'] as List?) ?? const [])
          .map((e) => InternalMailFolder.fromJson(e as Map<String, dynamic>))
          .toList();
      if (!mounted) return;
      String nextActive = _activeFolderUuid;
      if (parsed.isEmpty) {
        nextActive = '';
      } else if (!parsed.any((f) => f.typeUuid == nextActive)) {
        final received = parsed
            .where((f) => f.title.trim().toLowerCase() == 'pvt_received')
            .firstOrNull;
        nextActive = (received ?? parsed.first).typeUuid;
      }
      setState(() {
        _folders = parsed;
        _activeFolderUuid = nextActive;
        if (parsed.isEmpty) {
          _messages = [];
          _loading = false;
        }
      });
    } catch (e) {
      if (mounted && _folders.isEmpty) {
        setState(() {
          _loading = false;
          _error = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  Future<void> _loadMessages(String folderUuid, {required bool refresh}) async {
    if (!mounted || folderUuid.isEmpty) return;
    if (_messages.isEmpty) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final raw = await RustBridge.invoke('internal_mail_list_messages', {
        'subject_id': widget.subjectId,
        'folder_uuid': folderUuid,
        'refresh': refresh,
      }) as List;
      if (!mounted || _activeFolderUuid != folderUuid) return;
      final list = raw
          .map((e) => InternalMailMessage.fromJson(e as Map<String, dynamic>))
          .toList();
      setState(() {
        _messages = list;
        _loading = false;
        _error = null;
        final folder = _folders.where((f) => f.typeUuid == folderUuid).firstOrNull;
        if (folder != null) {
          folder.messagesCount = list.length;
          folder.unreadCount = list.where((m) => !m.isRead).length;
        }
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          if (_messages.isEmpty) {
            _error = e.toString().replaceFirst('Exception: ', '');
          }
        });
      }
    }
  }

  Future<void> _selectFolder(String folderUuid) async {
    if (folderUuid == _activeFolderUuid) return;
    Haptics.selection();
    setState(() {
      _activeFolderUuid = folderUuid;
      _messages = [];
      _loading = true;
      _error = null;
    });
    await _loadMessages(folderUuid, refresh: false);
    await _loadMessages(folderUuid, refresh: true);
  }

  Future<void> _refreshAll() async {
    await _loadFolders(refresh: true);
    if (_activeFolderUuid.isNotEmpty) {
      await _loadMessages(_activeFolderUuid, refresh: true);
    }
  }

  Future<void> _openMessage(InternalMailMessage item) async {
    Haptics.selection();
    if (!item.isRead) {
      setState(() {
        item.isRead = true;
        final folder = _folders.where((f) => f.typeUuid == _activeFolderUuid).firstOrNull;
        if (folder != null) {
          folder.unreadCount = _messages.where((m) => !m.isRead).length;
        }
      });
    }
    final folderObj = _folders.where((f) => f.typeUuid == _activeFolderUuid).firstOrNull;
    final folderLabel = folderObj != null
        ? _translateFolderTitle(folderObj.title, widget.appState.i18n)
        : widget.appState.i18n.t('internalMail.folderReceived');
    if (!mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => InternalMailDetailScreen(
          appState: widget.appState,
          subjectId: widget.subjectId,
          folderUuid: _activeFolderUuid,
          folderLabel: folderLabel,
          item: item,
        ),
      ),
    );
  }

  String _formatDate(int ms) {
    if (ms <= 0) return '—';
    return DateFormat('dd MMM yyyy · HH:mm').format(DateTime.fromMillisecondsSinceEpoch(ms));
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;

    final filtered = _messages.where((m) {
      if (_search.isEmpty) return true;
      final hay = '${m.title} ${m.authoredBy} ${m.recipients}'.toLowerCase();
      return hay.contains(_search);
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              i18n.t('internalMail.title'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
            ),
            Text(
              widget.subjectName,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant),
            ),
          ],
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: () {
              Haptics.light();
              _refreshAll();
            },
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_folders.isNotEmpty) ...[
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final f in _folders)
                          Padding(
                            padding: const EdgeInsets.only(right: 6),
                            child: ChoiceChip(
                              label: Text(() {
                                final lbl = _translateFolderTitle(f.title, i18n);
                                if (f.unreadCount > 0) {
                                  return '$lbl (${f.unreadCount}/${f.messagesCount})';
                                }
                                if (f.messagesCount > 0) {
                                  return '$lbl (${f.messagesCount})';
                                }
                                return lbl;
                              }()),
                              selected: f.typeUuid == _activeFolderUuid,
                              onSelected: (_) => _selectFolder(f.typeUuid),
                            ),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 8),
                ],
                TextField(
                  onChanged: (v) => setState(() => _search = v.trim().toLowerCase()),
                  decoration: InputDecoration(
                    hintText: i18n.t('internalMail.searchHint'),
                    prefixIcon: const Icon(Icons.search, size: 20),
                    isDense: true,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: _loading && _messages.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : _error != null && _messages.isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(_error!, textAlign: TextAlign.center),
                        ),
                      )
                    : RefreshIndicator(
                        onRefresh: _refreshAll,
                        child: filtered.isEmpty
                            ? ListView(
                                children: [
                                  const SizedBox(height: 80),
                                  Center(
                                    child: Text(
                                      i18n.t('internalMail.empty'),
                                      style: TextStyle(color: cs.onSurfaceVariant),
                                    ),
                                  ),
                                ],
                              )
                            : ListView.separated(
                                itemCount: filtered.length,
                                separatorBuilder: (_, __) => const Divider(height: 1),
                                itemBuilder: (_, idx) {
                                  final m = filtered[idx];
                                  final unread = !m.isRead;
                                  final subject = m.title.trim().isEmpty
                                      ? i18n.t('internalMail.noSubject')
                                      : m.title.trim();
                                  return ListTile(
                                    onTap: () => _openMessage(m),
                                    leading: Stack(
                                      clipBehavior: Clip.none,
                                      children: [
                                        CircleAvatar(
                                          backgroundColor: unread
                                              ? cs.primary.withValues(alpha: 0.16)
                                              : cs.surfaceContainerHighest,
                                          child: Icon(
                                            unread ? Icons.mark_email_unread_outlined : Icons.mail_outline,
                                            size: 20,
                                            color: unread ? cs.primary : cs.onSurfaceVariant,
                                          ),
                                        ),
                                        if (unread)
                                          Positioned(
                                            right: -2,
                                            top: -2,
                                            child: Container(
                                              width: 10,
                                              height: 10,
                                              decoration: BoxDecoration(
                                                color: cs.primary,
                                                shape: BoxShape.circle,
                                              ),
                                            ),
                                          ),
                                      ],
                                    ),
                                    title: Text(
                                      subject,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontWeight: unread ? FontWeight.w700 : FontWeight.w500,
                                      ),
                                    ),
                                    subtitle: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        const SizedBox(height: 2),
                                        Text(
                                          m.authoredBy.isEmpty ? '—' : m.authoredBy,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            fontSize: 12.5,
                                            fontWeight: unread ? FontWeight.w600 : FontWeight.normal,
                                            color: cs.onSurfaceVariant,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                _formatDate(m.createdOnMs),
                                                style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant),
                                              ),
                                            ),
                                            if (m.attachments.isNotEmpty) ...[
                                              Icon(Icons.attach_file, size: 14, color: cs.onSurfaceVariant),
                                              const SizedBox(width: 2),
                                              Text(
                                                '${m.attachments.length}',
                                                style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant),
                                              ),
                                            ],
                                          ],
                                        ),
                                      ],
                                    ),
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

class InternalMailDetailScreen extends StatefulWidget {
  final AppState appState;
  final int subjectId;
  final String folderUuid;
  final String folderLabel;
  final InternalMailMessage item;

  const InternalMailDetailScreen({
    super.key,
    required this.appState,
    required this.subjectId,
    required this.folderUuid,
    required this.folderLabel,
    required this.item,
  });

  @override
  State<InternalMailDetailScreen> createState() => _InternalMailDetailScreenState();
}

class _InternalMailDetailScreenState extends State<InternalMailDetailScreen> {
  WebViewController? _webCtrl;
  bool _loadingDetail = true;
  late InternalMailMessage _detail;

  @override
  void initState() {
    super.initState();
    _detail = widget.item;
    WidgetsBinding.instance.addPostFrameCallback((_) => _loadFullMessage());
  }

  Future<void> _loadFullMessage() async {
    try {
      final raw = await RustBridge.invoke('internal_mail_get_message', {
        'subject_id': widget.subjectId,
        'folder_uuid': widget.folderUuid,
        'message_id': widget.item.messageId,
      }) as Map<String, dynamic>;
      if (!mounted) return;
      _detail = InternalMailMessage.fromJson(raw);
    } catch (_) {}
    if (!mounted) return;
    _initWebView(_detail.bodyHtml);
    setState(() => _loadingDetail = false);
  }

  void _openZoomedImage(String src) {
    if (!mounted || src.isEmpty) return;
    Widget imageWidget;
    if (src.startsWith('data:image/') && src.contains(';base64,')) {
      try {
        final b64Part = src.substring(src.indexOf(';base64,') + 8);
        final Uint8List bytes = base64Decode(b64Part);
        imageWidget = Image.memory(bytes, fit: BoxFit.contain);
      } catch (_) {
        return;
      }
    } else if (src.startsWith('http://') || src.startsWith('https://')) {
      imageWidget = Image.network(src, fit: BoxFit.contain);
    } else {
      return;
    }

    Navigator.of(context).push(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (ctx) => Scaffold(
          backgroundColor: Colors.black,
          appBar: AppBar(
            backgroundColor: Colors.black,
            foregroundColor: Colors.white,
            elevation: 0,
          ),
          body: Center(
            child: InteractiveViewer(
              minScale: 0.8,
              maxScale: 5.0,
              child: imageWidget,
            ),
          ),
        ),
      ),
    );
  }

  void _initWebView(String bodyHtml) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final textCol = isDark ? '#eaeaf0' : '#1f2026';
    final bgCol = isDark ? '#121216' : '#ffffff';
    final linkCol = isDark ? '#ff6b6b' : '#d42022';

    final wrapped = '''<!DOCTYPE html><html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0">
<style>
  html, body { max-width: 100%; overflow-x: hidden; box-sizing: border-box; }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    font-family: -apple-system, Roboto, sans-serif;
    font-size: 15px;
    line-height: 1.55;
    color: $textCol;
    background: $bgCol;
    margin: 0;
    padding: 14px 16px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  a { color: $linkCol; word-break: break-all; }
  img { max-width: 100% !important; height: auto !important; border-radius: 6px; }
  table { max-width: 100% !important; width: auto !important; display: block; overflow-x: auto; }
  pre { max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
<script>
  document.addEventListener('click', function(e) {
    var img = e.target && e.target.closest ? e.target.closest('img') : null;
    if (img && img.src && window.ImageTap) {
      e.preventDefault();
      window.ImageTap.postMessage(img.src);
    }
  });
</script>
</head><body>$bodyHtml</body></html>''';

    final ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(isDark ? const Color(0xFF121216) : Colors.white)
      ..addJavaScriptChannel(
        'ImageTap',
        onMessageReceived: (msg) => _openZoomedImage(msg.message),
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (req) {
            final url = req.url;
            if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('mailto:')) {
              launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
              return NavigationDecision.prevent;
            }
            return NavigationDecision.navigate;
          },
        ),
      )
      ..loadHtmlString(wrapped);

    setState(() => _webCtrl = ctrl);
  }

  String _formatDate(int ms) {
    if (ms <= 0) return '—';
    return DateFormat('dd MMM yyyy · HH:mm').format(DateTime.fromMillisecondsSinceEpoch(ms));
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;
    final subject = _detail.title.trim().isEmpty
        ? i18n.t('internalMail.noSubject')
        : _detail.title.trim();

    return Scaffold(
      appBar: AppBar(
        title: Text(widget.folderLabel, maxLines: 1, overflow: TextOverflow.ellipsis),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  subject,
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 6),
                Text(
                  '${i18n.t('internalMail.fromLabel')}: ${_detail.authoredBy.isEmpty ? '—' : _detail.authoredBy}',
                  style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
                ),
                if (_detail.recipients.trim().isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    '${i18n.t('internalMail.toLabel')}: ${_detail.recipients}',
                    style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
                  ),
                ],
                const SizedBox(height: 2),
                Text(
                  '${i18n.t('internalMail.dateLabel')}: ${_formatDate(_detail.createdOnMs)}',
                  style: TextStyle(fontSize: 12.5, color: cs.onSurfaceVariant),
                ),
                if (_detail.attachments.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    i18n.t('internalMail.attachmentsHint'),
                    style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant),
                  ),
                  const SizedBox(height: 4),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [
                      for (final att in _detail.attachments)
                        Chip(
                          avatar: const Icon(Icons.attach_file, size: 15),
                          label: Text(att, style: const TextStyle(fontSize: 12)),
                          visualDensity: VisualDensity.compact,
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: _loadingDetail || _webCtrl == null
                ? const Center(child: CircularProgressIndicator())
                : WebViewWidget(controller: _webCtrl!),
          ),
        ],
      ),
    );
  }
}
