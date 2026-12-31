@echo off
cd /d "%~dp0"
python -X utf8 -B -c "import webbrowser,threading,agent; app=agent.Agent(('127.0.0.1',8765)); url='http://127.0.0.1:'+str(app.server_port); print(url,flush=True); threading.Timer(0.5,webbrowser.open,args=(url,)).start(); app.serve_forever()"
pause
