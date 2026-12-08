import 'package:material_ui/material_ui.dart';

import 'src/app.dart';
import 'src/config/app_config.dart';
import 'src/core/api/api_client.dart';
import 'src/features/auth/auth_controller.dart';
import 'src/features/auth/secure_token_storage.dart';

void main() {
  final auth = AuthController(
    api: ApiClient(baseUrl: AppConfig.apiBaseUrl),
    storage: SecureTokenStorage(),
  );
  runApp(MyPlannerApp(auth: auth));
}
