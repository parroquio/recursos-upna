import 'package:flutter/material.dart';

import 'screens/home_shell.dart';
import 'screens/login_screen.dart';
import 'services/notifications_service.dart';
import 'state/app_state.dart';

const Color kUpnaRed = Color(0xFFE32526);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await NotificationsService.init();
  try {
    await NotificationsService.registerBackgroundMailSync();
  } catch (_) {}

  final appState = AppState();
  await appState.init();

  runApp(RecursosUpnaApp(appState: appState));
}

class RecursosUpnaApp extends StatelessWidget {
  final AppState appState;
  const RecursosUpnaApp({super.key, required this.appState});

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: appState,
      builder: (context, _) {
        return MaterialApp(
          title: 'Recursos UPNA',
          debugShowCheckedModeBanner: false,
          themeMode: appState.themeMode,
          theme: ThemeData(
            useMaterial3: true,
            colorScheme: ColorScheme.fromSeed(seedColor: kUpnaRed, brightness: Brightness.light),
          ),
          darkTheme: ThemeData(
            useMaterial3: true,
            colorScheme: ColorScheme.fromSeed(seedColor: kUpnaRed, brightness: Brightness.dark),
          ),
          home: appState.loading
              ? const Scaffold(body: Center(child: CircularProgressIndicator()))
              : appState.loggedIn
                  ? HomeShell(appState: appState)
                  : LoginScreen(appState: appState),
        );
      },
    );
  }
}
