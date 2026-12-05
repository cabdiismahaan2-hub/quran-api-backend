package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAudioURLMappings(t *testing.T) {
	tests:=[]struct{ edition,want string }{
		{"ar.yasser","https://the-quran-project.github.io/Quran-Audio/Data/4/1_1.mp3"},
		{"ar.shatri","https://the-quran-project.github.io/Quran-Audio/Data/2/1_1.mp3"},
		{"ar.abdulbasit","https://everyayah.com/data/Abdul_Basit_Murattal_64kbps/001001.mp3"},
		{"ar.sudais","https://everyayah.com/data/Abdurrahmaan_As-Sudais_192kbps/001001.mp3"},
		{"ar.shuraim","https://everyayah.com/data/Saood_ash-Shuraym_128kbps/001001.mp3"},
		{"ar.muhammadayoub","https://everyayah.com/data/Muhammad_Ayyoub_128kbps/001001.mp3"},
	}
	for _,tt:=range tests { t.Run(tt.edition,func(t *testing.T){ r,ok:=reciterFor(tt.edition,"ar.alafasy"); if !ok { t.Fatal("reciter missing") }; if got:=audioURL(r,1,1); got!=tt.want { t.Fatalf("got %q, want %q",got,tt.want) } }) }
}
func TestAhmedAlAjmyEdition(t *testing.T) {
	r,ok:=reciterFor("ar.ajamy","ar.alafasy"); if !ok { t.Fatal("reciter missing") }
	if got:=audioEdition(r); got!="ar.ahmedajamy" { t.Fatalf("got %q",got) }
}
func TestParseSurah(t *testing.T) {
	for _,n:=range []string{"1","114"} { if _,ok:=parseSurah(n); !ok { t.Fatalf("%s should be valid",n) } }
	for _,n:=range []string{"0","115","abc"} { if _,ok:=parseSurah(n); ok { t.Fatalf("%s should be invalid",n) } }
}
func TestHealthEndpoint(t *testing.T) {
	a:=&app{apiBase:defaultAPIBase,defaultReciter:"ar.alafasy",cache:newCache(),client:http.DefaultClient,limiter:newRateLimiter(120)}
	req:=httptest.NewRequest(http.MethodGet,"/health",nil); rec:=httptest.NewRecorder(); a.handler().ServeHTTP(rec,req)
	if rec.Code!=http.StatusOK { t.Fatalf("got status %d",rec.Code) }
}
