# 조각 파일들(화면 틀, 모양, 동작 코드, 엑셀 라이브러리)을 index.html 하나로 합치는 스크립트
# 쓰는 법: python3 build.py
import pathlib
root = pathlib.Path(__file__).parent
tpl = (root / 'src/index.template.html').read_text(encoding='utf-8')
css = (root / 'src/app.css').read_text(encoding='utf-8')
app = (root / 'src/app.js').read_text(encoding='utf-8')
xlsx = (root / 'vendor/xlsx.full.min.js').read_text(encoding='utf-8')
# 코드 안에 </script 라는 글자가 있으면 브라우저가 거기서 코드가 끝난 줄 알기 때문에 풀어 쓴다
xlsx = xlsx.replace('</script', '<\\/script').replace('</SCRIPT', '<\\/SCRIPT')
app = app.replace('</script', '<\\/script')
import re
ver = re.search(r"APP_VERSION = '([^']+)'", app).group(1)  # 코드에 적힌 버전을 읽어 온다
out = tpl.replace('__VER__', ver).replace('/*__CSS__*/', css).replace('/*__XLSX__*/', xlsx).replace('/*__APP__*/', app)
(root / 'index.html').write_text(out, encoding='utf-8')
print('만든 파일: index.html', f'{(root / "index.html").stat().st_size/1024:.0f} KB')
# 화면이 "새 버전이 올라왔나" 견줄 수 있게 버전만 적은 작은 파일도 같이 만든다
import json
(root / 'version.json').write_text(json.dumps({'version': ver}, ensure_ascii=False) + '\n', encoding='utf-8')
print('버전 파일: version.json', ver)
