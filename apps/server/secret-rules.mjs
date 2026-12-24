// gitleaks v8.30.1 config/gitleaks.toml (MIT License, Copyright (c) 2019 Zachary Rice), plus one url-password rule.
// 217 rules kept; dropped: freemius-secret-key (path rule), hashicorp-tf-password (path rule), kubernetes-secret-yaml (path rule), nuget-config-password (path rule), pkcs12-file (path rule), jwt-base64 (does not compile in JS).
const r = String.raw, words = (s) => s.split(' ');
// '= secret' is gitleaks' assignment form: one of the names, an operator, then the secret. <end> closes a secret.
const END = r`)(?:[\x60'"\s;]|\\[nr]|$)`, UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const assigned = (names, secret) => r`[\w.-]{0,50}?(?:${names})(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(${secret}` + END;
// What a rule has beyond its row: keywords that are not its names, the regex group, and what it lets pass.
const MORE = {
  'atlassian-api-token': { keywords: words('atlassian confluence jira atatt3') },
  'etsy-access-token': { keywords: words('etsy') },
  'generic-api-key': { keywords: words('access api auth key credential creds passwd password secret token'), allow: { secret: [[r`^[a-zA-Z_.-]+$`, '']], match: [[r`(?:access(?:ibility|or)|access[_.-]?id|random[_.-]?access|api[_.-]?(?:id|name|version)|rapid|capital|[a-z0-9-]*?api[a-z0-9-]*?:jar:|author|X-MS-Exchange-Organization-Auth|Authentication-Results|(?:credentials?[_.-]?id|withCredentials)|(?:bucket|foreign|hot|idx|natural|primary|pub(?:lic)?|schema|sequence)[_.-]?key|(?:turkey)|key[_.-]?(?:alias|board|code|frame|id|length|mesh|name|pair|press(?:ed)?|ring|selector|signature|size|stone|storetype|word|up|down|left|right)|key[_.-]?vault[_.-]?(?:id|name)|keyVaultToStoreSecrets|key(?:store|tab)[_.-]?(?:file|path)|issuerkeyhash|(?-i:[DdMm]onkey|[DM]ONKEY)|keying|(?:secret)[_.-]?(?:length|name|size)|UserSecretsId|(?:csrf)[_.-]?token|(?:io\.jsonwebtoken[ \t]?:[ \t]?[\w-]+)|(?:api|credentials|token)[_.-]?(?:endpoint|ur[il])|public[_.-]?token|(?:key|token)[_.-]?file|(?-i:(?:[A-Z_]+=\n[A-Z_]+=|[a-z_]+=\n[a-z_]+=)(?:\n|(?![\s\S])))|(?-i:(?:[A-Z.]+=\n[A-Z.]+=|[a-z.]+=\n[a-z.]+=)(?:\n|(?![\s\S]))))`, 'i']], line: [
      [r`--mount=type=secret,`, ''],
      [r`import[ \t]+{[ \t\w,]+}[ \t]+from[ \t]+['"][^'"]+['"]`, ''],
    ], stop: words('000000 6fe4476ee5a1832882e326b506d14126 _ec2_ aaaaaa about abstract academy acces account act- act. act_ action active actively activity adapter add- add-on add. add_ addon addres admin adobe advanced adventure agent agile air- air. air_ ajax akka alert alfred algorithm all- all. all_ alloy alpha amazon amqp analysi analytic analyzer android angular angularj animate animation another ansible answer ant- ant. ant_ any- any. any_ apache app- app. app_ apple arch archive archived arduino array art- art. art_ article asp- asp. asp_ asset async atom attention audio audit aura auth author authorize auto automated automatic awesome aws_ azure back backbone backend backup bar- bar. bar_ base based bash basic batch been beer behavior being benchmark best beta better big- big. big_ binary binding bit- bit. bit_ bitcoin block blog board book bookmark boost boot bootstrap bosh bot- bot. bot_ bower box- box. box_ boxen bracket branch bridge browser brunch buffer bug- bug. bug_ build builder building buildout buildpack built bundle busines but- but. but_ button cache caching cakephp calendar call camera campfire can- can. can_ canva captcha capture card carousel case cassandra cat- cat. cat_ category center cento challenge change changelog channel chart chat cheat check checker chef ches chinese chosen chrome ckeditor clas classe classic clean cli- cli. cli_ client clojure clone closure cloud club cluster cms- cms_ coco code coding coffee color combination combo command commander comment commit common community compas compiler complete component composer computer computing con- con. con_ concept conf config connect connector console contact container contao content contest context control convert converter conway\' cookbook cookie cool copy cordova core couchbase couchdb countdown counter course craft crawler create creating creator credential crm- crm. crm_ cros crud csv- csv. csv_ cube cucumber cuda current currently custom daemon dark dart dash dashboard data database date day- day. day_ dead debian debug debugger deck define del- del. del_ delete demo deploy design designer desktop detection detector dev- dev. dev_ develop developer device devise diff digital directive directory discovery display django dns- dns_ doc- doc. doc_ docker docpad doctrine document doe- doe. doe_ dojo dom- dom. dom_ domain don\'t done dot- dot. dot_ dotfile download draft drag drill drive driven driver drop dropbox drupal dsl- dsl. dsl_ dynamic easy ecdsa eclipse edit editing edition editor element emac email embed embedded ember emitter emulator encoding endpoint engine english enhanced entity entry env_ episode erlang error espresso event evented example exchange exercise experiment expire exploit explorer export exporter expres ext- ext. ext_ extended extension external extra extractor fabric facebook factory fake fast feature feed fewfwef ffmpeg field file filter find finder firefox firmware first fish fix- fix_ flash flask flat flex flexible flickr flow fluent fluentd fluid folder font force foreman fork form format formatter forum foundry framework free friend friendly front-end frontend ftp- ftp. ftp_ fuel full fun- fun. fun_ func future gaia gallery game gateway gem- gem. gem_ gen- gen. gen_ general generator generic genetic get- get. get_ getenv getting ghost gist git- git. git_ github gitignore gitlab glas gmail gnome gnu- gnu. gnu_ goal golang gollum good google gpu- gpu. gpu_ gradle grail graph graphic great grid groovy group grunt guard gui- gui. gui_ guide guideline gulp gwt- gwt. gwt_ hack hackathon hacker hacking hadoop haml handler hardware has- has_ hash haskell have haxe hello help helper here hero heroku high hipchat history home homebrew homepage hook host hosting hot- hot. hot_ house how- how. how_ html http hub- hub. hub_ hubot human icon ide- ide. ide_ idea identity idiomatic image impact import important importer impres index infinite info injection inline input inside inspector instagram install installer instant intellij interface internet interview into intro ionic iphone ipython irc- irc_ iso- iso. iso_ issue jade jasmine java jbos jekyll jenkin jetbrains job- job. job_ joomla jpa- jpa. jpa_ jquery json just kafka karma kata kernel keyboard kindle kit- kit. kit_ kitchen knife koan kohana lab- lab. lab_ lambda lamp language laravel last latest latex launcher layer layout lazy ldap leaflet league learn learning led- led. led_ leetcode les- les. les_ level leveldb lib- lib. lib_ librarie library license life liferay light lightbox like line link linked linkedin linux lisp list lite little load loader local location lock log- log. log_ logger logging logic login logstash longer look love lua- lua. lua_ mac- mac. mac_ machine made magento magic mail make maker making man- man. man_ manage manager manifest manual map- map. map_ mapper mapping markdown markup master math matrix maven md5 mean media mediawiki meetup memcached memory menu merchant message messaging meta metadata meteor method metric micro middleman migration minecraft miner mini minimal mirror mit- mit. mit_ mobile mocha mock mod- mod. mod_ mode model modern modular module modx money mongo mongodb mongoid mongoose monitor monkey more motion moved movie mozilla mqtt mule multi multiple music mustache mvc- mvc. mvc_ mysql nagio name native need neo- neo. neo_ nest nested net- net. net_ nette network new- new. new_ next nginx ninja nlp- nlp. nlp_ node nodej nosql not- not. not_ note notebook notepad notice notifier now- now. now_ number oauth object objective obsolete ocaml octopres official old- old. old_ onboard online only open opencv opengl openshift openwrt option oracle org- org. org_ origin original orm- orm. orm_ osx- osx_ our- our. our_ out- out. out_ output over overview own- own. own_ pack package packet page panel paper paperclip para parallax parallel parse parser parsing particle party password patch path pattern payment paypal pdf- pdf. pdf_ pebble people perl personal phalcon phoenix phone phonegap photo php- php. php_ physic picker pipeline platform play player please plu- plu. plu_ plug-in plugin plupload png- png. png_ poker polyfill polymer pool pop- pop. pop_ popcorn popup port portable portal portfolio post power powered powerful prelude pretty preview principle print pro- pro. pro_ problem proc product profile profiler program progres project protocol prototype provider proxy public pull puppet pure purpose push pusher pyramid python quality query queue quick rabbitmq rack radio rail railscast random range raspberry rdf- rdf. rdf_ react reactive read reader readme ready real real-time reality realtime recipe recorder red- red. red_ reddit redi redmine reference refinery refresh registry related release remote rendering repo report request require required requirej research resource response resque rest restful resume reveal reverse review riak rich right ring robot role room router routing rpc- rpc. rpc_ rpg- rpg. rpg_ rspec ruby- ruby. ruby_ rule run- run. run_ runner running runtime rust rvm- rvm. rvm_ salt sample sandbox sas- sas. sas_ sbt- sbt. sbt_ scala scalable scanner schema scheme school science scraper scratch screen script scroll scs- scs. scs_ sdk- sdk. sdk_ sdl- sdl. sdl_ search secure security see- see. see_ seed select selector selenium semantic sencha send sentiment serie server service session set- set. set_ setting setup sha1 sha2 sha256 share shared sharing sheet shell shield shipping shop shopify shortener should show showcase side silex simple simulator single site skeleton sketch skin slack slide slider slim small smart smtp snake snapshot snippet soap social socket software solarized solr solution solver some soon source space spark spatial spec sphinx spine spotify spree spring sprite sql- sql. sql_ sqlite ssh- ssh. ssh_ stack staging standard stanford start started starter startup stat statamic state static statistic statsd statu steam step still stm- stm. stm_ storage store storm story strategy stream streaming string stripe structure studio study stuff style sublime sugar suite summary super support supported svg- svg. svg_ svn- svn. svn_ swagger swift switch switcher symfony symphony sync synopsi syntax system tab- tab. tab_ table tag- tag. tag_ talk target task tcp- tcp. tcp_ tdd- tdd. tdd_ team tech template term terminal testing tetri text textmate theme theory three thrift time timeline timer tiny tinymce tip- tip. tip_ title todo todomvc token tool toolbox toolkit top- top. top_ tornado touch tower tracker tracking traffic training transfer translate transport tree trello try- try. try_ tumblr tut- tut. tut_ tutorial tweet twig twitter type typo ubuntu uiview ultimate under unit unity universal unix update updated upgrade upload uploader uri- uri. uri_ url- url. url_ usage usb- usb. usb_ use- use. use_ used useful user using util utilitie utility vagrant validator value variou varnish version via- via. via_ video view viewer vim- vim. vim_ vimrc virtual vision visual vpn want warning watch watcher wave way- way. way_ weather web- web_ webapp webgl webhook webkit webrtc website websocket welcome what what\' when where which why- why. why_ widget wifi wiki win- win. win_ window wip- wip. wip_ within without wizard word wordpres work worker workflow working workshop world wrapper write writer writing written www- www. www_ xamarin xcode xml- xml. xml_ xmpp xxxxxx yahoo yaml yandex yeoman yet- yet. yet_ yii- yii. yii_ youtube yui- yui. yui_ zend zero zip- zip. zip_ zsh- zsh. zsh_') } },
  'gocardless-api-token': { keywords: words('live_ gocardless') },
  'linkedin-client-id': { keywords: words('linkedin linked_in linked-in') },
  'linkedin-client-secret': { keywords: words('linkedin linked_in linked-in') },
  'lob-api-key': { keywords: words('test_ live_') },
  'lob-pub-api-key': { keywords: words('test_pub live_pub _pub') },
  'mailchimp-api-key': { keywords: words('mailchimp') },
  'messagebird-api-token': { keywords: words('messagebird message-bird message_bird') },
  'messagebird-client-id': { keywords: words('messagebird message-bird message_bird') },
  'new-relic-browser-api-token': { keywords: words('nrjs-') },
  'new-relic-insert-key': { keywords: words('nrii-') },
  'new-relic-user-api-key': { keywords: words('nrak') },
  'nytimes-access-token': { keywords: words('nytimes new-york-times newyorktimes') },
  'sidekiq-secret': { keywords: words('bundle_enterprise__contribsys__com bundle_gems__contribsys__com') },
  'snyk-api-token': { keywords: words('snyk') },
  'sonar-api-token': { keywords: words('sonar'), group: 2 },
  'sumologic-access-token': { keywords: words('sumo') },
  'typeform-api-token': { keywords: words('tfp_') },
  'aws-access-token': { allow: { secret: [[r`.+EXAMPLE$`, '']] } },
  'curl-auth-user': { allow: { secret: [
      [r`[^:]+:(?:change(?:it|me)|pass(?:word)?|pwd|test|token|\*+|x+)`, ''],
      [r`['"]?<[^>]+>['"]?:['"]?<[^>]+>|<[^:]+:[^>]+>['"]?`, ''],
      [r`[^:]+:\[[^]]+]`, ''],
      [r`['"]?[^:]+['"]?:['"]?\$(?:\d|\w+|\{(?:\d|\w+)})['"]?`, ''],
      [r`\$\([^)]+\):\$\([^)]+\)`, ''],
      [r`['"]?\$?{{[^}]+}}['"]?:['"]?\$?{{[^}]+}}['"]?`, ''],
    ] } },
  'gcp-api-key': { allow: { secret: [
      [r`AIzaSyabcdefghijklmnopqrstuvwxyz1234567`, ''],
      [r`AIzaSyAnLA7NfeLquW1tJFpx_eQCxoX-oo6YyIs`, ''],
      [r`AIzaSyCkEhVjf3pduRDt6d1yKOMitrUEke8agEM`, ''],
      [r`AIzaSyDMAScliyLx7F0NPDEJi1QmyCgHIAODrlU`, ''],
      [r`AIzaSyD3asb-2pEZVqMkmL6M9N6nHZRR_znhrh0`, ''],
      [r`AIzayDNSXIbFmlXbIE6mCzDLQAqITYefhixbX4A`, ''],
      [r`AIzaSyAdOS2zB6NCsk1pCdZ4-P6GBdi_UUPwX7c`, ''],
      [r`AIzaSyASWm6HmTMdYWpgMnjRBjxcQ9CKctWmLd4`, ''],
      [r`AIzaSyANUvH9H9BsUccjsu2pCmEkOPjjaXeDQgY`, ''],
      [r`AIzaSyA5_iVawFQ8ABuTZNUdcwERLJv_a_p4wtM`, ''],
      [r`AIzaSyA4UrcGxgwQFTfaI3no3t7Lt1sjmdnP5sQ`, ''],
      [r`AIzaSyDSb51JiIcB6OJpwwMicseKRhhrOq1cS7g`, ''],
      [r`AIzaSyBF2RrAIm4a0mO64EShQfqfd2AFnzAvvuU`, ''],
      [r`AIzaSyBcE-OOIbhjyR83gm4r2MFCu4MJmprNXsw`, ''],
      [r`AIzaSyB8qGxt4ec15vitgn44duC5ucxaOi4FmqE`, ''],
      [r`AIzaSyA8vmApnrHNFE0bApF4hoZ11srVL_n0nvY`, ''],
    ] } },
  'vault-service-token': { allow: { secret: [[r`s\.[A-Za-z]{24}`, '']] } },
  'url-password': { group: 1, allow: { secret: [[r`^(?:\*+|x+|password|pass|changeme|\$\{?\w+\}?)$`, 'i']] } },
};
// id, entropy, keywords (split at commas; an assignment's names, split at |), source; (i): ignores case, as every assignment does.
const RULES = r`
1password-secret-key  3.8  a3-  \bA3-[A-Z0-9]{6}-(?:(?:[A-Z0-9]{11})|(?:[A-Z0-9]{6}-[A-Z0-9]{5}))-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}\b
1password-service-account-token  4  ops_  ops_eyJ[a-zA-Z0-9+/]{250,}={0,3}
adafruit-api-key  0  adafruit  = [a-z0-9_-]{32}
adobe-client-id  2  adobe  = [a-f0-9]{32}
adobe-client-secret  2  p8e-  \b(p8e-(?i:[a-z0-9]{32})<end>
age-secret-key  0  age-secret-key-1  AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}
airtable-api-key  0  airtable  = [a-z0-9]{17}
airtable-personnal-access-token  0  airtable  \b(pat[a-zA-Z0-9]{14}\.[a-f0-9]{64})\b
algolia-api-key  0  algolia  = [a-z0-9]{32}
alibaba-access-key-id  2  ltai  \b(LTAI(?i:[a-z0-9]{20})<end>
alibaba-secret-key  2  alibaba  = [a-z0-9]{30}
anthropic-admin-api-key  0  sk-ant-admin01  \b(sk-ant-admin01-[a-zA-Z0-9_\-]{93}AA<end>
anthropic-api-key  0  sk-ant-api03  \b(sk-ant-api03-[a-zA-Z0-9_\-]{93}AA<end>
artifactory-api-key  4.5  akcp  \bAKCp[A-Za-z0-9]{69}\b
artifactory-reference-token  4.5  cmvmd  \bcmVmd[A-Za-z0-9]{59}\b
asana-client-id  0  asana  = [0-9]{16}
asana-client-secret  0  asana  = [a-z0-9]{32}
atlassian-api-token  3.5  (?-i:ATLASSIAN|[Aa]tlassian)|(?-i:CONFLUENCE|[Cc]onfluence)|(?-i:JIRA|[Jj]ira)  = [a-z0-9]{20}[a-f0-9]{4})(?:[\x60'"\s;]|\\[nr]|$)|\b(ATATT3[A-Za-z0-9_\-=]{186}
authress-service-client-access-key  2  sc_,ext_,scauth_,authress_  \b((?:sc|ext|scauth|authress)_(?i:[a-z0-9]{5,30}\.[a-z0-9]{4,6}\.(?-i:acc)[_-][a-z0-9-]{10,32}\.[a-z0-9+/_=-]{30,120})<end>
aws-access-token  3  a3t,akia,asia,abia,acca  \b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b
aws-amazon-bedrock-api-key-long-lived  3  absk  \b(ABSK[A-Za-z0-9+/]{109,269}={0,2}<end>
aws-amazon-bedrock-api-key-short-lived  3  bedrock-api-key-  bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t
azure-ad-client-secret  3  q~  (?:^|[\\'"\x60\s>=:(,)])([a-zA-Z0-9_~.]{3}\dQ~[a-zA-Z0-9_~.-]{31,34})(?:$|[\\'"\x60\s<),])
beamer-api-token  0  beamer  = b_[a-z0-9=_\-]{44}
bitbucket-client-id  0  bitbucket  = [a-z0-9]{32}
bitbucket-client-secret  0  bitbucket  = [a-z0-9=_\-]{64}
bittrex-access-key  0  bittrex  = [a-z0-9]{32}
bittrex-secret-key  0  bittrex  = [a-z0-9]{32}
cisco-meraki-api-key  3  meraki  [\w.-]{0,50}?(?i:[\w.-]{0,50}?(?:(?-i:[Mm]eraki|MERAKI))(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{40}<end>
clickhouse-cloud-api-secret-key  3  4b1d  \b(4b1d[A-Za-z0-9]{38})\b
clojars-api-token  2  clojars_  (i) CLOJARS_[a-z0-9]{60}
cloudflare-api-key  2  cloudflare  = [a-z0-9_-]{40}
cloudflare-global-api-key  2  cloudflare  = [a-f0-9]{37}
cloudflare-origin-ca-key  2  cloudflare,v1.0-  \b(v1\.0-[a-f0-9]{24}-[a-f0-9]{146}<end>
codecov-access-token  0  codecov  = [a-z0-9]{32}
cohere-api-token  4  cohere,co_api_key  [\w.-]{0,50}?(?i:[\w.-]{0,50}?(?:cohere|CO_API_KEY)(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-zA-Z0-9]{40}<end>
coinbase-access-token  0  coinbase  = [a-z0-9_-]{64}
confluent-access-token  0  confluent  = [a-z0-9]{16}
confluent-secret-key  0  confluent  = [a-z0-9]{64}
contentful-delivery-api-token  0  contentful  = [a-z0-9=_\-]{43}
curl-auth-header  2.75  curl  \bcurl\b(?:.*?|.*?(?:[\r\n]{1,2}.*?){1,5})[ \t\n\r](?:-H|--header)(?:=|[ \t]{0,5})(?:"(?i:(?:Authorization:[ \t]{0,5}(?:Basic[ \t]([a-z0-9+/]{8,}={0,3})|(?:Bearer|(?:Api-)?Token)[ \t]([\w=~@.+/-]{8,})|([\w=~@.+/-]{8,}))|(?:(?:X-(?:[a-z]+-)?)?(?:Api-?)?(?:Key|Token)):[ \t]{0,5}([\w=~@.+/-]{8,}))"|'(?i:(?:Authorization:[ \t]{0,5}(?:Basic[ \t]([a-z0-9+/]{8,}={0,3})|(?:Bearer|(?:Api-)?Token)[ \t]([\w=~@.+/-]{8,})|([\w=~@.+/-]{8,}))|(?:(?:X-(?:[a-z]+-)?)?(?:Api-?)?(?:Key|Token)):[ \t]{0,5}([\w=~@.+/-]{8,}))')))(?:\B|\s|(?![\s\S]))
curl-auth-user  2  curl  \bcurl\b(?:.*|.*(?:[\r\n]{1,2}.*){1,5})[ \t\n\r](?:-u|--user)(?:=|[ \t]{0,5})("(:[^"]{3,}|[^:"]{3,}:|[^:"]{3,}:[^"]{3,})"|'([^:']{3,}:[^']{3,})'|((?:"[^"]{3,}"|'[^']{3,}'|[\w$@.-]+):(?:"[^"]{3,}"|'[^']{3,}'|[\w$${'{'}}@.-]+)))(?:\s|(?![\s\S]))
databricks-api-token  3  dapi  \b(dapi[a-f0-9]{32}(?:-\d)?<end>
datadog-access-token  0  datadog  = [a-z0-9]{40}
defined-networking-api-token  0  dnkey  = dnkey-[a-z0-9=_\-]{26}-[a-z0-9=_\-]{52}
digitalocean-access-token  3  doo_v1_  \b(doo_v1_[a-f0-9]{64}<end>
digitalocean-pat  3  dop_v1_  \b(dop_v1_[a-f0-9]{64}<end>
digitalocean-refresh-token  0  dor_v1_  (i) \b(dor_v1_[a-f0-9]{64}<end>
discord-api-token  0  discord  = [a-f0-9]{64}
discord-client-id  2  discord  = [0-9]{18}
discord-client-secret  2  discord  = [a-z0-9=_\-]{32}
doppler-api-token  2  dp.pt.  dp\.pt\.(?i:[a-z0-9]{43})
droneci-access-token  0  droneci  = [a-z0-9]{32}
dropbox-api-token  0  dropbox  = [a-z0-9]{15}
dropbox-long-lived-api-token  0  dropbox  = [a-z0-9]{11}(AAAAAAAAAA)[a-z0-9\-_=]{43}
dropbox-short-lived-api-token  0  dropbox  = sl\.[a-z0-9\-=_]{135}
duffel-api-token  2  duffel_  duffel_(?:test|live)_(?i:[a-z0-9_\-=]{43})
dynatrace-api-token  4  dt0c01.  dt0c01\.(?i:[a-z0-9]{24}\.[a-z0-9]{64})
easypost-api-token  2  ezak  \bEZAK(?i:[a-z0-9]{54}\b)
easypost-test-api-token  2  eztk  \bEZTK(?i:[a-z0-9]{54}\b)
etsy-access-token  3  (?-i:ETSY|[Ee]tsy)  = [a-z0-9]{24}
facebook-access-token  3  facebook  (i) \b(\d{15,16}(\||%)[0-9a-z\-_]{27,40}<end>
facebook-page-access-token  4  eaam,eaac  \b(EAA[MC](?i:[a-z0-9]{100,})<end>
facebook-secret  3  facebook  = [a-f0-9]{32}
fastly-api-token  0  fastly  = [a-z0-9=_\-]{32}
finicity-api-token  0  finicity  = [a-f0-9]{32}
finicity-client-secret  0  finicity  = [a-z0-9]{20}
finnhub-access-token  0  finnhub  = [a-z0-9]{20}
flickr-access-token  0  flickr  = [a-z0-9]{32}
flutterwave-encryption-key  2  flwseck_test  FLWSECK_TEST-(?i:[a-h0-9]{12})
flutterwave-public-key  2  flwpubk_test  FLWPUBK_TEST-(?i:[a-h0-9]{32}-X)
flutterwave-secret-key  2  flwseck_test  FLWSECK_TEST-(?i:[a-h0-9]{32}-X)
flyio-access-token  4  fo1_,fm1,fm2_  \b((?:fo1_[\w-]{43}|fm1[ar]_[a-zA-Z0-9+\/]{100,}={0,3}|fm2_[a-zA-Z0-9+\/]{100,}={0,3})<end>
frameio-api-token  0  fio-u-  fio-u-(?i:[a-z0-9\-_=]{64})
freshbooks-access-token  0  freshbooks  = [a-z0-9]{64}
gcp-api-key  4  aiza  \b(AIza[\w-]{35}<end>
generic-api-key  3.5  access|auth|(?-i:[Aa]pi|API)|credential|creds|key|passw(?:or)?d|secret|token  = [\w.=-]{10,150}|[a-z0-9][a-z0-9+/]{11,}={0,3}
github-app-token  3  ghu_,ghs_  (?:ghu|ghs)_[0-9a-zA-Z]{36}
github-fine-grained-pat  3  github_pat_  github_pat_\w{82}
github-oauth  3  gho_  gho_[0-9a-zA-Z]{36}
github-pat  3  ghp_  ghp_[0-9a-zA-Z]{36}
github-refresh-token  3  ghr_  ghr_[0-9a-zA-Z]{36}
gitlab-cicd-job-token  3  glcbt-  glcbt-[0-9a-zA-Z]{1,5}_[0-9a-zA-Z_-]{20}
gitlab-deploy-token  3  gldt-  gldt-[0-9a-zA-Z_\-]{20}
gitlab-feature-flag-client-token  3  glffct-  glffct-[0-9a-zA-Z_\-]{20}
gitlab-feed-token  3  glft-  glft-[0-9a-zA-Z_\-]{20}
gitlab-incoming-mail-token  3  glimt-  glimt-[0-9a-zA-Z_\-]{25}
gitlab-kubernetes-agent-token  3  glagent-  glagent-[0-9a-zA-Z_\-]{50}
gitlab-oauth-app-secret  3  gloas-  gloas-[0-9a-zA-Z_\-]{64}
gitlab-pat  3  glpat-  glpat-[\w-]{20}
gitlab-pat-routable  4  glpat-  \bglpat-[0-9a-zA-Z_-]{27,300}\.[0-9a-z]{2}[0-9a-z]{7}\b
gitlab-ptt  3  glptt-  glptt-[0-9a-f]{40}
gitlab-rrt  3  gr1348941  GR1348941[\w-]{20}
gitlab-runner-authentication-token  3  glrt-  glrt-[0-9a-zA-Z_\-]{20}
gitlab-runner-authentication-token-routable  4  glrt-  \bglrt-t\d_[0-9a-zA-Z_\-]{27,300}\.[0-9a-z]{2}[0-9a-z]{7}\b
gitlab-scim-token  3  glsoat-  glsoat-[0-9a-zA-Z_\-]{20}
gitlab-session-cookie  3  _gitlab_session=  _gitlab_session=[0-9a-z]{32}
gitter-access-token  0  gitter  = [a-z0-9_-]{40}
gocardless-api-token  0  gocardless  = live_(?i:[a-z0-9\-_=]{40})
grafana-api-key  3  eyjrijoi  (i) \b(eyJrIjoi[A-Za-z0-9]{70,400}={0,3}<end>
grafana-cloud-api-token  3  glc_  (i) \b(glc_[A-Za-z0-9+/]{32,400}={0,3}<end>
grafana-service-account-token  3  glsa_  (i) \b(glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}<end>
harness-api-key  0  pat.,sat.  (?:pat|sat)\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9]{24}\.[a-zA-Z0-9]{20}
hashicorp-tf-api-token  3.5  atlasv1  (i) [a-z0-9]{14}\.(?-i:atlasv1)\.[a-z0-9\-_=]{60,70}
heroku-api-key  0  heroku  = <uuid>
heroku-api-key-v2  4  hrku-aa  \b((HRKU-AA[0-9a-zA-Z_-]{58})<end>
hubspot-api-key  0  hubspot  = [0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}
huggingface-access-token  2  hf_  \b(hf_(?i:[a-z]{34})<end>
huggingface-organization-api-token  2  api_org_  \b(api_org_(?i:[a-z]{34})<end>
infracost-api-token  3  ico-  \b(ico-[a-zA-Z0-9]{32}<end>
intercom-api-key  0  intercom  = [a-z0-9=_\-]{60}
intra42-client-secret  3  intra,s-s4t2ud-,s-s4t2af-  \b(s-s4t2(?:ud|af)-(?i:[abcdef0123456789]{64})<end>
jfrog-api-key  0  jfrog|artifactory|bintray|xray  = [a-z0-9]{73}
jfrog-identity-token  0  jfrog|artifactory|bintray|xray  = [a-z0-9]{64}
jwt  3  ey  \b(ey[a-zA-Z0-9]{17,}\.ey[a-zA-Z0-9\/\\_-]{17,}\.(?:[a-zA-Z0-9\/\\_-]{10,}={0,2})?<end>
kraken-access-token  0  kraken  = [a-z0-9\/=_\+\-]{80,90}
kucoin-access-token  0  kucoin  = [a-f0-9]{24}
kucoin-secret-key  0  kucoin  = <uuid>
launchdarkly-access-token  0  launchdarkly  = [a-z0-9=_\-]{40}
linear-api-key  2  lin_api_  lin_api_(?i:[a-z0-9]{40})
linear-client-secret  2  linear  = [a-f0-9]{32}
linkedin-client-id  2  linked[_-]?in  = [a-z0-9]{14}
linkedin-client-secret  2  linked[_-]?in  = [a-z0-9]{16}
lob-api-key  0  lob  = (live|test)_[a-f0-9]{35}
lob-pub-api-key  0  lob  = (test|live)_pub_[a-f0-9]{31}
looker-client-id  0  looker  = [a-z0-9]{20}
looker-client-secret  0  looker  = [a-z0-9]{24}
mailchimp-api-key  0  MailchimpSDK.initialize|mailchimp  = [a-f0-9]{32}-us\d\d
mailgun-private-api-token  0  mailgun  = key-[a-f0-9]{32}
mailgun-pub-key  0  mailgun  = pubkey-[a-f0-9]{32}
mailgun-signing-key  0  mailgun  = [a-h0-9]{32}-[a-h0-9]{8}-[a-h0-9]{8}
mapbox-api-token  0  mapbox  = pk\.[a-z0-9]{60}\.[a-z0-9]{22}
mattermost-access-token  0  mattermost  = [a-z0-9]{26}
maxmind-license-key  4  _mmk  \b([A-Za-z0-9]{6}_[A-Za-z0-9]{29}_mmk<end>
messagebird-api-token  0  message[_-]?bird  = [a-z0-9]{25}
messagebird-client-id  0  message[_-]?bird  = <uuid>
microsoft-teams-webhook  0  webhook.office.com,webhookb2,incomingwebhook  https://[a-z0-9]+\.webhook\.office\.com/webhookb2/[a-z0-9]{8}-([a-z0-9]{4}-){3}[a-z0-9]{12}@[a-z0-9]{8}-([a-z0-9]{4}-){3}[a-z0-9]{12}/IncomingWebhook/[a-z0-9]{32}/[a-z0-9]{8}-([a-z0-9]{4}-){3}[a-z0-9]{12}
netlify-access-token  0  netlify  = [a-z0-9=_\-]{40,46}
new-relic-browser-api-token  0  new-relic|newrelic|new_relic  = NRJS-[a-f0-9]{19}
new-relic-insert-key  0  new-relic|newrelic|new_relic  = NRII-[a-z0-9-]{32}
new-relic-user-api-id  0  new-relic|newrelic|new_relic  = [a-z0-9]{64}
new-relic-user-api-key  0  new-relic|newrelic|new_relic  = NRAK-[a-z0-9]{27}
notion-api-token  4  ntn_  \b(ntn_[0-9]{11}[A-Za-z0-9]{32}[A-Za-z0-9]{3}<end>
npm-access-token  2  npm_  (i) \b(npm_[a-z0-9]{36}<end>
nytimes-access-token  0  nytimes|new-york-times,|newyorktimes  = [a-z0-9=_\-]{32}
octopus-deploy-api-key  3  api-  \b(API-[A-Z0-9]{26}<end>
okta-access-token  4  okta  [\w.-]{0,50}?(?i:[\w.-]{0,50}?(?:(?-i:[Oo]kta|OKTA))(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(00[\w=\-]{40}<end>
openai-api-key  3  t3blbkfj  \b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})\b|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20}<end>
openshift-user-token  3.5  sha256~  \b(sha256~[\w-]{43})(?:[^\w-]|(?![\s\S]))
perplexity-api-key  4  pplx-  \b(pplx-[a-zA-Z0-9]{48})(?:[\x60'"\s;]|\\[nr]|$|\b)
plaid-api-token  0  plaid  = access-(?:sandbox|development|production)-<uuid>
plaid-client-id  3.5  plaid  = [a-z0-9]{24}
plaid-secret-key  3.5  plaid  = [a-z0-9]{30}
planetscale-api-token  3  pscale_tkn_  \b(pscale_tkn_(?i:[\w=\.-]{32,64})<end>
planetscale-oauth-token  3  pscale_oauth_  \b(pscale_oauth_[\w=\.-]{32,64}<end>
planetscale-password  3  pscale_pw_  (i) \b(pscale_pw_(?i:[\w=\.-]{32,64})<end>
postman-api-token  3  pmak-  \b(PMAK-(?i:[a-f0-9]{24}\-[a-f0-9]{34})<end>
prefect-api-token  2  pnu_  \b(pnu_[a-zA-Z0-9]{36}<end>
private-key  0  -----begin  (i) -----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S-]{64,}?KEY(?: BLOCK)?-----
privateai-api-token  3  privateai,private_ai,private-ai  [\w.-]{0,50}?(?i:[\w.-]{0,50}?(?:private[_-]?ai)(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32}<end>
pulumi-api-token  2  pul-  \b(pul-[a-f0-9]{40}<end>
pypi-upload-token  3  pypi-ageichlwas5vcmc  pypi-AgEIcHlwaS5vcmc[\w-]{50,1000}
rapidapi-access-token  0  rapidapi  = [a-z0-9_-]{50}
readme-api-token  2  rdme_  \b(rdme_[a-z0-9]{70}<end>
rubygems-api-token  2  rubygems_  \b(rubygems_[a-f0-9]{48}<end>
scalingo-api-token  2  tk-us-  \b(tk-us-[\w-]{48}<end>
sendbird-access-id  0  sendbird  = <uuid>
sendbird-access-token  0  sendbird  = [a-f0-9]{40}
sendgrid-api-token  2  sg.  \b(SG\.(?i:[a-z0-9=_\-\.]{66})<end>
sendinblue-api-token  2  xkeysib-  \b(xkeysib-[a-f0-9]{64}\-(?i:[a-z0-9]{16})<end>
sentry-access-token  3  sentry  = [a-f0-9]{64}
sentry-org-token  4.5  sntrys_eyjpyxqio  \bsntrys_eyJpYXQiO[a-zA-Z0-9+/]{10,200}(?:LCJyZWdpb25fdXJs|InJlZ2lvbl91cmwi|cmVnaW9uX3VybCI6)[a-zA-Z0-9+/]{10,200}={0,2}_[a-zA-Z0-9+/]{43}(?:[^a-zA-Z0-9+/]|(?![\s\S]))
sentry-user-token  3.5  sntryu_  \b(sntryu_[a-f0-9]{64}<end>
settlemint-application-access-token  3  sm_aat  \b(sm_aat_[a-zA-Z0-9]{16}<end>
settlemint-personal-access-token  3  sm_pat  \b(sm_pat_[a-zA-Z0-9]{16}<end>
settlemint-service-access-token  3  sm_sat  \b(sm_sat_[a-zA-Z0-9]{16}<end>
shippo-api-token  2  shippo_  \b(shippo_(?:live|test)_[a-fA-F0-9]{40}<end>
shopify-access-token  2  shpat_  shpat_[a-fA-F0-9]{32}
shopify-custom-access-token  2  shpca_  shpca_[a-fA-F0-9]{32}
shopify-private-app-access-token  2  shppa_  shppa_[a-fA-F0-9]{32}
shopify-shared-secret  2  shpss_  shpss_[a-fA-F0-9]{32}
sidekiq-secret  0  BUNDLE_ENTERPRISE__CONTRIBSYS__COM|BUNDLE_GEMS__CONTRIBSYS__COM  = [a-f0-9]{8}:[a-f0-9]{8}
sidekiq-sensitive-url  0  gems.contribsys.com,enterprise.contribsys.com  (i) \bhttps?://([a-f0-9]{8}:[a-f0-9]{8})@(?:gems.contribsys.com|enterprise.contribsys.com)(?:[\/|\#|\?|:]|$)
slack-app-token  2  xapp  (i) xapp-\d-[A-Z0-9]+-\d+-[a-z0-9]+
slack-bot-token  3  xoxb  xoxb-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*
slack-config-access-token  2  xoxe.xoxb-,xoxe.xoxp-  (i) xoxe.xox[bp]-\d-[A-Z0-9]{163,166}
slack-config-refresh-token  2  xoxe-  (i) xoxe-\d-[A-Z0-9]{146}
slack-legacy-bot-token  2  xoxb  xoxb-[0-9]{8,14}-[a-zA-Z0-9]{18,26}
slack-legacy-token  2  xoxo,xoxs  xox[os]-\d+-\d+-\d+-[a-fA-F\d]+
slack-legacy-workspace-token  2  xoxa,xoxr  xox[ar]-(?:\d-)?[0-9a-zA-Z]{8,48}
slack-user-token  2  xoxp-,xoxe-  xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34}
slack-webhook-url  0  hooks.slack.com  (?:https?://)?hooks.slack.com/(?:services|workflows|triggers)/[A-Za-z0-9+/]{43,56}
snyk-api-token  0  snyk[_.-]?(?:(?:api|oauth)[_.-]?)?(?:key|token)  = <uuid>
sonar-api-token  0  sonar[_.-]?(login|token)  = (?:squ_|sqp_|sqa_)?[a-z0-9=_\-]{40}
sourcegraph-access-token  3  sgp_,sourcegraph  (i) \b(\b(sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|[a-fA-F0-9]{40})\b<end>
square-access-token  2  sq0atp-,eaaa  \b((?:EAAA|sq0atp-)[\w-]{22,60}<end>
squarespace-access-token  0  squarespace  = <uuid>
stripe-access-token  2  sk_test,sk_live,sk_prod,rk_test,rk_live,rk_prod  \b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99}<end>
sumologic-access-id  3  sumo  [\w.-]{0,50}?(?i:[\w.-]{0,50}?(?:(?-i:[Ss]umo|SUMO))(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(su[a-zA-Z0-9]{12}<end>
sumologic-access-token  3  (?-i:[Ss]umo|SUMO)  = [a-z0-9]{64}
telegram-bot-api-token  0  telegr  = [0-9]{5,16}:(?-i:A)[a-z0-9_\-]{34}
travisci-access-token  0  travis  = [a-z0-9]{22}
twilio-api-key  3  sk  SK[0-9a-fA-F]{32}
twitch-api-token  0  twitch  = [a-z0-9]{30}
twitter-access-secret  0  twitter  = [a-z0-9]{45}
twitter-access-token  0  twitter  = [0-9]{15,25}-[a-zA-Z0-9]{20,40}
twitter-api-key  0  twitter  = [a-z0-9]{25}
twitter-api-secret  0  twitter  = [a-z0-9]{50}
twitter-bearer-token  0  twitter  = A{22}[a-zA-Z0-9%]{80,100}
typeform-api-token  0  typeform  = tfp_[a-z0-9\-_\.=]{59}
vault-batch-token  4  hvb.  \b(hvb\.[\w-]{138,300}<end>
vault-service-token  3.5  hvs.,s.  \b((?:hvs\.[\w-]{90,120}|s\.(?i:[a-z0-9]{24}))<end>
yandex-access-token  0  yandex  = t1\.[A-Z0-9a-z_-]+[=]{0,2}\.[A-Z0-9a-z_-]{86}[=]{0,2}
yandex-api-key  0  yandex  = AQVN[A-Za-z0-9_\-]{35,38}
yandex-aws-access-token  0  yandex  = YC[a-zA-Z0-9_\-]{38}
zendesk-secret-key  0  zendesk  = [a-z0-9]{40}
url-password  0  ://  (i) \b[a-z][a-z0-9+.-]*://[^\s:/@]+:([^\s/@]{3,})@`;
const rule = (row) => {
  const [id, entropy, names, text] = row.split('  '), [, form, body] = text.replaceAll('<uuid>', UUID).match(/^(= |\(i\) )?(.*)$/), more = MORE[id] ?? {};
  return { id, source: form === '= ' ? assigned(names, body) : body.replace('<end>', () => END), flags: form ? 'i' : '',
    keywords: more.keywords ?? names.split(form === '= ' ? '|' : ','), entropy: +entropy, group: more.group ?? 0, allow: { secret: [], match: [], line: [], stop: [], ...more.allow } };
};
export default {
  rules: RULES.trim().split('\n').map(rule),
  allow: [
    [r`^true|false|null$`, 'i'],
    [r`^(?i:a+|b+|c+|d+|e+|f+|g+|h+|i+|j+|k+|l+|m+|n+|o+|p+|q+|r+|s+|t+|u+|v+|w+|x+|y+|z+|\*+|\.+)$`, ''],
    [r`^\$(?:\d+|{\d+})$`, ''],
    [r`^\$(?:[A-Z_]+|[a-z_]+)$`, ''],
    ["^\\${(?:[A-Z_]+|[a-z_]+)}$", ''],
    [r`^\{\{[ \t]*[\w ().|]+[ \t]*}}$`, ''],
    [r`^\$\{\{[ \t]*(?:(?:env|github|secrets|vars)(?:\.[A-Za-z]\w+)+[\w "'&./=|]*)[ \t]*}}$`, ''],
    [r`^%(?:[A-Z_]+|[a-z_]+)%$`, ''],
    [r`^%[+\-# 0]?[bcdeEfFgGoOpqstTUvxX]$`, ''],
    [r`^\{\d{0,2}}$`, ''],
    [r`^@(?:[A-Z_]+|[a-z_]+)@$`, ''],
    [r`^/Users/(?i:[a-z0-9]+/[\w .-/]+$)`, ''],
    [r`^/(?:bin|etc|home|opt|tmp|usr|var)/[\w ./-]+$`, ''],
  ],
  stop: words('014df517-39d1-4453-b7b3-9930c563627c abcdefghijklmnopqrstuvwxyz'),
};
