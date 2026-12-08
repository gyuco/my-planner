import 'package:material_ui/material_ui.dart';

import 'src/app.dart';
import 'src/config/app_config.dart';
import 'src/core/api/api_client.dart';
import 'src/features/auth/auth_controller.dart';
import 'src/features/auth/secure_token_storage.dart';
import 'src/features/realtime/realtime_board.dart';

void main() {
  final api = ApiClient(baseUrl: AppConfig.apiBaseUrl);
  final auth = AuthController(api: api, storage: SecureTokenStorage());
  runApp(MyPlannerApp(auth: auth, api: api, realtime: connectRealtime));
}
