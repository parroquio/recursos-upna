String detectMailDomain(String username) {
  final local = username.trim().split('@').first.trim();
  return RegExp(r'^[^.\s]+\.\d{6}$').hasMatch(local) ? 'e.unavarra.es' : 'unavarra.es';
}

class UserSettings {
  final String username;
  final int academicYear;
  final bool keepSession;
  final bool autostart;
  final bool autostartMinimized;
  final bool minimizeToTray;
  final bool notifications;
  final bool notifDownloads;
  final bool notifMail;
  final bool notifAnnouncements;
  final bool notifAnnouncementsGeneral;
  final bool notifAssignments;
  final bool notifDueSoon;
  final bool notifInternalMail;
  final String theme;
  final String uiLanguage;
  final String defaultView;
  final String? downloadDir;
  final String mailFirstName;
  final String mailLastName;
  final String mailDomain;
  final bool mailSignatureEnabled;
  final String mailSignature;

  UserSettings({
    required this.username,
    required this.academicYear,
    required this.keepSession,
    required this.autostart,
    required this.autostartMinimized,
    required this.minimizeToTray,
    required this.notifications,
    this.notifDownloads = true,
    this.notifMail = true,
    this.notifAnnouncements = true,
    this.notifAnnouncementsGeneral = false,
    this.notifAssignments = true,
    this.notifDueSoon = true,
    this.notifInternalMail = true,
    required this.theme,
    required this.uiLanguage,
    this.defaultView = 'files',
    required this.downloadDir,
    required this.mailFirstName,
    required this.mailLastName,
    required this.mailDomain,
    required this.mailSignatureEnabled,
    required this.mailSignature,
  });

  factory UserSettings.fromJson(Map<String, dynamic> j) {
    final user = (j['username'] ?? '') as String;
    return UserSettings(
      username: user,
      academicYear: (j['academic_year'] ?? 2026) as int,
      keepSession: (j['keep_session'] ?? true) as bool,
      autostart: (j['autostart'] ?? true) as bool,
      autostartMinimized: (j['autostart_minimized'] ?? true) as bool,
      minimizeToTray: (j['minimize_to_tray'] ?? true) as bool,
      notifications: (j['notifications'] ?? true) as bool,
      notifDownloads: (j['notif_downloads'] ?? true) as bool,
      notifMail: (j['notif_mail'] ?? true) as bool,
      notifAnnouncements: (j['notif_announcements'] ?? true) as bool,
      notifAnnouncementsGeneral: (j['notif_announcements_general'] ?? false) as bool,
      notifAssignments: (j['notif_assignments'] ?? true) as bool,
      notifDueSoon: (j['notif_due_soon'] ?? true) as bool,
      notifInternalMail: (j['notif_internal_mail'] ?? true) as bool,
      theme: (j['theme'] ?? 'system') as String,
      uiLanguage: (j['ui_language'] ?? 'es') as String,
      defaultView: (j['default_view'] ?? 'files') as String,
      downloadDir: j['download_dir'] as String?,
      mailFirstName: (j['mail_first_name'] ?? '') as String,
      mailLastName: (j['mail_last_name'] ?? '') as String,
      mailDomain: detectMailDomain(user),
      mailSignatureEnabled: (j['mail_signature_enabled'] ?? false) as bool,
      mailSignature: (j['mail_signature'] ?? '') as String,
    );
  }

  Map<String, dynamic> toJson() => {
        'username': username,
        'academic_year': academicYear,
        'keep_session': keepSession,
        'autostart': autostart,
        'autostart_minimized': autostartMinimized,
        'minimize_to_tray': minimizeToTray,
        'notifications': notifications,
        'notif_downloads': notifDownloads,
        'notif_mail': notifMail,
        'notif_announcements': notifAnnouncements,
        'notif_announcements_general': notifAnnouncementsGeneral,
        'notif_assignments': notifAssignments,
        'notif_due_soon': notifDueSoon,
        'notif_internal_mail': notifInternalMail,
        'theme': theme,
        'ui_language': uiLanguage,
        'default_view': defaultView,
        'download_dir': downloadDir,
        'mail_first_name': mailFirstName,
        'mail_last_name': mailLastName,
        'mail_domain': detectMailDomain(username),
        'mail_signature_enabled': mailSignatureEnabled,
        'mail_signature': mailSignature,
      };

  UserSettings copyWith({
    String? username,
    int? academicYear,
    bool? keepSession,
    bool? notifications,
    bool? notifDownloads,
    bool? notifMail,
    bool? notifAnnouncements,
    bool? notifAnnouncementsGeneral,
    bool? notifAssignments,
    bool? notifDueSoon,
    bool? notifInternalMail,
    String? theme,
    String? uiLanguage,
    String? defaultView,
    String? downloadDir,
    String? mailFirstName,
    String? mailLastName,
    bool? mailSignatureEnabled,
    String? mailSignature,
  }) {
    final nextUser = username ?? this.username;
    return UserSettings(
      username: nextUser,
      academicYear: academicYear ?? this.academicYear,
      keepSession: keepSession ?? this.keepSession,
      autostart: autostart,
      autostartMinimized: autostartMinimized,
      minimizeToTray: minimizeToTray,
      notifications: notifications ?? this.notifications,
      notifDownloads: notifDownloads ?? this.notifDownloads,
      notifMail: notifMail ?? this.notifMail,
      notifAnnouncements: notifAnnouncements ?? this.notifAnnouncements,
      notifAnnouncementsGeneral: notifAnnouncementsGeneral ?? this.notifAnnouncementsGeneral,
      notifAssignments: notifAssignments ?? this.notifAssignments,
      notifDueSoon: notifDueSoon ?? this.notifDueSoon,
      notifInternalMail: notifInternalMail ?? this.notifInternalMail,
      theme: theme ?? this.theme,
      uiLanguage: uiLanguage ?? this.uiLanguage,
      defaultView: defaultView ?? this.defaultView,
      downloadDir: downloadDir ?? this.downloadDir,
      mailFirstName: mailFirstName ?? this.mailFirstName,
      mailLastName: mailLastName ?? this.mailLastName,
      mailDomain: detectMailDomain(nextUser),
      mailSignatureEnabled: mailSignatureEnabled ?? this.mailSignatureEnabled,
      mailSignature: mailSignature ?? this.mailSignature,
    );
  }
}

class LanguageItem {
  final int code;
  final String name;
  LanguageItem({required this.code, required this.name});
  factory LanguageItem.fromJson(Map<String, dynamic> j) =>
      LanguageItem(code: j['code'] as int, name: j['name'] as String);
}

class Subject {
  final int id;
  final String degree;
  final int yearLevel;
  final String code;
  final String name;
  final int languageCode;
  final String languageName;
  final bool isEnrolled;
  final int? customYear;
  final int sortOrder;
  final bool isHidden;

  Subject({
    required this.id,
    required this.degree,
    required this.yearLevel,
    required this.code,
    required this.name,
    required this.languageCode,
    required this.languageName,
    required this.isEnrolled,
    this.customYear,
    this.sortOrder = 0,
    this.isHidden = false,
  });

  factory Subject.fromJson(Map<String, dynamic> j) => Subject(
        id: j['id'] as int,
        degree: j['degree'] as String,
        yearLevel: j['year_level'] as int,
        code: j['code'] as String,
        name: j['name'] as String,
        languageCode: j['language_code'] as int,
        languageName: j['language_name'] as String,
        isEnrolled: j['is_enrolled'] as bool,
        customYear: j['custom_year'] as int?,
        sortOrder: (j['sort_order'] ?? 0) as int,
        isHidden: (j['is_hidden'] ?? false) as bool,
      );
}

class WebDavItem {
  final String name;
  final String relPath;
  final bool isDir;
  final int size;
  final String? lastModified;
  final String? contentType;
  final String extension;

  WebDavItem({
    required this.name,
    required this.relPath,
    required this.isDir,
    required this.size,
    this.lastModified,
    this.contentType,
    required this.extension,
  });

  factory WebDavItem.fromJson(Map<String, dynamic> j) => WebDavItem(
        name: j['name'] as String,
        relPath: j['rel_path'] as String,
        isDir: j['is_dir'] as bool,
        size: (j['size'] ?? 0) as int,
        lastModified: j['last_modified'] as String?,
        contentType: j['content_type'] as String?,
        extension: (j['extension'] ?? '') as String,
      );
}

class MailFolder {
  final String name;
  final String? delimiter;
  final String attributes;
  int totalCount;
  int unreadCount;

  MailFolder({
    required this.name,
    this.delimiter,
    required this.attributes,
    required this.totalCount,
    required this.unreadCount,
  });

  factory MailFolder.fromJson(Map<String, dynamic> j) => MailFolder(
        name: j['name'] as String,
        delimiter: j['delimiter'] as String?,
        attributes: (j['attributes'] ?? '') as String,
        totalCount: (j['total_count'] ?? 0) as int,
        unreadCount: (j['unread_count'] ?? 0) as int,
      );
}

class MailAttachmentMeta {
  final int index;
  final String filename;
  final String contentType;
  final int size;

  MailAttachmentMeta({
    required this.index,
    required this.filename,
    required this.contentType,
    required this.size,
  });

  factory MailAttachmentMeta.fromJson(Map<String, dynamic> j) => MailAttachmentMeta(
        index: j['index'] as int,
        filename: j['filename'] as String,
        contentType: (j['content_type'] ?? 'application/octet-stream') as String,
        size: (j['size'] ?? 0) as int,
      );
}

class MailSummary {
  final String folder;
  final int uid;
  final String? messageId;
  final String subject;
  final String fromAddr;
  final String toAddr;
  final String ccAddr;
  final String? dateRaw;
  final int dateTs;
  final String snippet;
  bool isSeen;
  bool isFlagged;
  final bool hasAttachments;
  final bool bodyFetched;

  MailSummary({
    required this.folder,
    required this.uid,
    this.messageId,
    required this.subject,
    required this.fromAddr,
    required this.toAddr,
    required this.ccAddr,
    this.dateRaw,
    required this.dateTs,
    required this.snippet,
    required this.isSeen,
    required this.isFlagged,
    required this.hasAttachments,
    required this.bodyFetched,
  });

  factory MailSummary.fromJson(Map<String, dynamic> j) => MailSummary(
        folder: j['folder'] as String,
        uid: j['uid'] as int,
        messageId: j['message_id'] as String?,
        subject: (j['subject'] ?? '') as String,
        fromAddr: (j['from_addr'] ?? '') as String,
        toAddr: (j['to_addr'] ?? '') as String,
        ccAddr: (j['cc_addr'] ?? '') as String,
        dateRaw: j['date_raw'] as String?,
        dateTs: (j['date_ts'] ?? 0) as int,
        snippet: (j['snippet'] ?? '') as String,
        isSeen: (j['is_seen'] ?? false) as bool,
        isFlagged: (j['is_flagged'] ?? false) as bool,
        hasAttachments: (j['has_attachments'] ?? false) as bool,
        bodyFetched: (j['body_fetched'] ?? false) as bool,
      );
}

class MailDetail {
  final MailSummary summary;
  final String? bodyText;
  final String? bodyHtml;
  final List<MailAttachmentMeta> attachments;

  MailDetail({
    required this.summary,
    this.bodyText,
    this.bodyHtml,
    required this.attachments,
  });

  factory MailDetail.fromJson(Map<String, dynamic> j) => MailDetail(
        summary: MailSummary.fromJson(j),
        bodyText: j['body_text'] as String?,
        bodyHtml: j['body_html'] as String?,
        attachments: ((j['attachments'] as List?) ?? [])
            .map((e) => MailAttachmentMeta.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}

class MailAccountInfo {
  final String? senderName;
  final String senderEmail;
  final String senderDisplay;

  MailAccountInfo({
    this.senderName,
    required this.senderEmail,
    required this.senderDisplay,
  });

  factory MailAccountInfo.fromJson(Map<String, dynamic> j) => MailAccountInfo(
        senderName: j['sender_name'] as String?,
        senderEmail: (j['sender_email'] ?? '') as String,
        senderDisplay: (j['sender_display'] ?? '') as String,
      );
}

class AnnouncementAttachment {
  final String name;
  final String url;
  final String? mimeType;

  AnnouncementAttachment({
    required this.name,
    required this.url,
    this.mimeType,
  });

  factory AnnouncementAttachment.fromJson(Map<String, dynamic> j) => AnnouncementAttachment(
        name: (j['name'] ?? 'Adjunto') as String,
        url: (j['url'] ?? '') as String,
        mimeType: j['mime_type'] as String?,
      );
}

class AnnouncementItem {
  final String id;
  final String siteId;
  final String siteTitle;
  final String title;
  final String bodyHtml;
  final String author;
  final int createdOnMs;
  final List<AnnouncementAttachment> attachments;
  bool isRead;

  AnnouncementItem({
    required this.id,
    required this.siteId,
    required this.siteTitle,
    required this.title,
    required this.bodyHtml,
    required this.author,
    required this.createdOnMs,
    required this.attachments,
    required this.isRead,
  });

  factory AnnouncementItem.fromJson(Map<String, dynamic> j) => AnnouncementItem(
        id: (j['id'] ?? '') as String,
        siteId: (j['site_id'] ?? '') as String,
        siteTitle: (j['site_title'] ?? '') as String,
        title: (j['title'] ?? '') as String,
        bodyHtml: (j['body_html'] ?? '') as String,
        author: (j['author'] ?? '') as String,
        createdOnMs: (j['created_on_ms'] ?? 0) as int,
        attachments: ((j['attachments'] as List?) ?? const [])
            .map((e) => AnnouncementAttachment.fromJson(e as Map<String, dynamic>))
            .toList(),
        isRead: (j['is_read'] ?? false) as bool,
      );
}

class AssignmentItem {
  final String id;
  final String siteId;
  final String siteTitle;
  final String title;
  final String instructionsHtml;
  final String status;
  final int openTimeMs;
  final int dueTimeMs;
  final int closeTimeMs;
  final String submissionStatus;
  final bool submitted;
  final bool graded;
  final String? grade;
  final String? maxGrade;
  final bool allowResubmission;
  final String webUrl;
  final List<AnnouncementAttachment> attachments;
  bool isSeen;

  AssignmentItem({
    required this.id,
    required this.siteId,
    required this.siteTitle,
    required this.title,
    required this.instructionsHtml,
    required this.status,
    required this.openTimeMs,
    required this.dueTimeMs,
    required this.closeTimeMs,
    required this.submissionStatus,
    required this.submitted,
    required this.graded,
    this.grade,
    this.maxGrade,
    required this.allowResubmission,
    required this.webUrl,
    required this.attachments,
    required this.isSeen,
  });

  factory AssignmentItem.fromJson(Map<String, dynamic> j) => AssignmentItem(
        id: (j['id'] ?? '') as String,
        siteId: (j['site_id'] ?? '') as String,
        siteTitle: (j['site_title'] ?? '') as String,
        title: (j['title'] ?? '') as String,
        instructionsHtml: (j['instructions_html'] ?? '') as String,
        status: (j['status'] ?? 'OPEN') as String,
        openTimeMs: (j['open_time_ms'] ?? 0) as int,
        dueTimeMs: (j['due_time_ms'] ?? 0) as int,
        closeTimeMs: (j['close_time_ms'] ?? 0) as int,
        submissionStatus: (j['submission_status'] ?? '') as String,
        submitted: (j['submitted'] ?? false) as bool,
        graded: (j['graded'] ?? false) as bool,
        grade: j['grade'] as String?,
        maxGrade: j['max_grade'] as String?,
        allowResubmission: (j['allow_resubmission'] ?? false) as bool,
        webUrl: (j['web_url'] ?? '') as String,
        attachments: ((j['attachments'] as List?) ?? const [])
            .map((e) => AnnouncementAttachment.fromJson(e as Map<String, dynamic>))
            .toList(),
        isSeen: (j['is_seen'] ?? false) as bool,
      );
}

class InternalMailFolder {
  final String siteId;
  final String typeUuid;
  final int topicId;
  final String title;
  int messagesCount;
  int unreadCount;

  InternalMailFolder({
    required this.siteId,
    required this.typeUuid,
    required this.topicId,
    required this.title,
    required this.messagesCount,
    required this.unreadCount,
  });

  factory InternalMailFolder.fromJson(Map<String, dynamic> j) => InternalMailFolder(
        siteId: (j['site_id'] ?? '') as String,
        typeUuid: (j['type_uuid'] ?? '') as String,
        topicId: (j['topic_id'] ?? 0) as int,
        title: (j['title'] ?? '') as String,
        messagesCount: (j['messages_count'] ?? 0) as int,
        unreadCount: (j['unread_count'] ?? 0) as int,
      );
}

class InternalMailMessage {
  final String siteId;
  final String folderUuid;
  final int messageId;
  final String title;
  final String bodyHtml;
  final String authoredBy;
  final String recipients;
  final int createdOnMs;
  final int lastModifiedMs;
  final String label;
  final List<String> attachments;
  bool isRead;

  InternalMailMessage({
    required this.siteId,
    required this.folderUuid,
    required this.messageId,
    required this.title,
    required this.bodyHtml,
    required this.authoredBy,
    required this.recipients,
    required this.createdOnMs,
    required this.lastModifiedMs,
    required this.label,
    required this.attachments,
    required this.isRead,
  });

  factory InternalMailMessage.fromJson(Map<String, dynamic> j) => InternalMailMessage(
        siteId: (j['site_id'] ?? '') as String,
        folderUuid: (j['folder_uuid'] ?? '') as String,
        messageId: (j['message_id'] ?? 0) as int,
        title: (j['title'] ?? '') as String,
        bodyHtml: (j['body_html'] ?? '') as String,
        authoredBy: (j['authored_by'] ?? '') as String,
        recipients: (j['recipients'] ?? '') as String,
        createdOnMs: (j['created_on_ms'] ?? 0) as int,
        lastModifiedMs: (j['last_modified_ms'] ?? 0) as int,
        label: (j['label'] ?? '') as String,
        attachments: ((j['attachments'] as List?) ?? const [])
            .map((e) => e.toString())
            .where((s) => s.trim().isNotEmpty)
            .toList(),
        isRead: (j['is_read'] ?? false) as bool,
      );
}

class ScheduleEvent {
  final String eventKey;
  final String weekStart;
  final String date;
  final int dayOfWeek; // 1 = Mon .. 7 = Sun
  final String startTime; // "HH:MM"
  final String endTime; // "HH:MM"
  final String startRaw;
  final String endRaw;
  final String title;
  final String aula;
  final String codAsignatura;
  final String className;
  final bool isHoliday;
  final int blocId;

  ScheduleEvent({
    required this.eventKey,
    required this.weekStart,
    required this.date,
    required this.dayOfWeek,
    required this.startTime,
    required this.endTime,
    required this.startRaw,
    required this.endRaw,
    required this.title,
    required this.aula,
    required this.codAsignatura,
    required this.className,
    required this.isHoliday,
    required this.blocId,
  });

  int get startMinutes => _parseHm(startTime);
  int get endMinutes => _parseHm(endTime);

  static int _parseHm(String hm) {
    final parts = hm.split(':');
    if (parts.length < 2) return 0;
    final h = int.tryParse(parts[0]) ?? 0;
    final m = int.tryParse(parts[1]) ?? 0;
    return h * 60 + m;
  }

  factory ScheduleEvent.fromJson(Map<String, dynamic> j) => ScheduleEvent(
        eventKey: (j['event_key'] ?? '') as String,
        weekStart: (j['week_start'] ?? '') as String,
        date: (j['date'] ?? '') as String,
        dayOfWeek: (j['day_of_week'] ?? 1) as int,
        startTime: (j['start_time'] ?? '') as String,
        endTime: (j['end_time'] ?? '') as String,
        startRaw: (j['start_raw'] ?? '') as String,
        endRaw: (j['end_raw'] ?? '') as String,
        title: (j['title'] ?? '') as String,
        aula: (j['aula'] ?? '') as String,
        codAsignatura: (j['cod_asignatura'] ?? '') as String,
        className: (j['class_name'] ?? '') as String,
        isHoliday: (j['is_holiday'] ?? false) as bool,
        blocId: (j['bloc_id'] ?? 0) as int,
      );
}

class HiddenScheduleRule {
  final int id;
  final String ruleType; // 'single' | 'recurring'
  final String eventKey;
  final String codAsignatura;
  final String title;
  final int dayOfWeek;
  final String startTime;
  final String endTime;
  final String date;
  final String aula;

  HiddenScheduleRule({
    required this.id,
    required this.ruleType,
    required this.eventKey,
    required this.codAsignatura,
    required this.title,
    required this.dayOfWeek,
    required this.startTime,
    required this.endTime,
    required this.date,
    required this.aula,
  });

  bool matches(ScheduleEvent ev) {
    if (ruleType == 'single') {
      return eventKey == ev.eventKey;
    }
    final sameSubject = codAsignatura.isNotEmpty
        ? ev.codAsignatura == codAsignatura
        : ev.title.toLowerCase() == title.toLowerCase();
    return sameSubject &&
        ev.dayOfWeek == dayOfWeek &&
        ev.startTime == startTime &&
        ev.endTime == endTime;
  }

  factory HiddenScheduleRule.fromJson(Map<String, dynamic> j) => HiddenScheduleRule(
        id: (j['id'] ?? 0) as int,
        ruleType: (j['rule_type'] ?? 'single') as String,
        eventKey: (j['event_key'] ?? '') as String,
        codAsignatura: (j['cod_asignatura'] ?? '') as String,
        title: (j['title'] ?? '') as String,
        dayOfWeek: (j['day_of_week'] ?? 0) as int,
        startTime: (j['start_time'] ?? '') as String,
        endTime: (j['end_time'] ?? '') as String,
        date: (j['date'] ?? '') as String,
        aula: (j['aula'] ?? '') as String,
      );
}

class ScheduleWeekData {
  final String weekStart;
  final List<ScheduleEvent> events;
  final List<HiddenScheduleRule> hiddenRules;

  ScheduleWeekData({
    required this.weekStart,
    required this.events,
    required this.hiddenRules,
  });

  factory ScheduleWeekData.fromJson(Map<String, dynamic> j) => ScheduleWeekData(
        weekStart: (j['week_start'] ?? '') as String,
        events: ((j['events'] as List?) ?? const [])
            .map((e) => ScheduleEvent.fromJson(e as Map<String, dynamic>))
            .toList(),
        hiddenRules: ((j['hidden_rules'] as List?) ?? const [])
            .map((e) => HiddenScheduleRule.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}
